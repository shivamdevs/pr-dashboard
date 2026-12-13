# pr-dashboard

A local dashboard of your GitHub pull requests across every account `gh` is signed in to. For each pull request
it shows the review decision and reviewers, CI (failed, running, cancelled, passed, with links to each check),
comments, unresolved review threads, the next step it needs (fix CI, resolve threads, wait for review, merge it…),
and the PR it is stacked on.

## Run it

It runs in the background through the `prm` script in [`scripts/prm.sh`](scripts/prm.sh), which uses alm's
`serve`. alm runs it through a symlink, so this file is the one to edit:

```bash
ln -s "$PWD/scripts/prm.sh" ~/.config/alm/scripts/prm.sh
```

Then:

```bash
prm up        # start it → http://localhost:4280
prm open      # start it if needed and open it
prm down      # stop it
prm restart   # after changing the code
prm status    # running? and what it tracks
prm logs -f
```

Or by hand: `bun run dev` (live reload) or `bun run start`. `PORT` picks the port.

## Using it

- **Add** opens the picker: choose an account, then yourself, one of its orgs, or "Shared with you", and tick
  repositories. "Add by name" takes any `owner/name` the account can read. Each repository is read with the
  account it was added with.
- **Mine** lists pull requests opened by any of your signed-in accounts; **Everyone** lists all of them.
- **Needs attention** (the default sort) puts what's blocked first: conflicts and failing CI, then requested
  changes, unresolved threads, and so on. The **Next step** column says what each PR is waiting for. "Needs
  you" counts the ones waiting on you, and the tab's title shows how many of yours.
- The tiles count what's shown and filter the list when clicked. Click a repository in the sidebar to see only
  its pull requests. Its GitHub icon opens it there, and its bin stops tracking it, after a confirmation (with Undo).
- Titles, numbers, branches, authors, reviewers, labels and stacked parents link to GitHub. The **⋯** on a row
  opens the PR, its files, checks or commits, and copies its link, a Markdown link, `owner/repo#number`, the
  branch name or a `gh pr checkout` command. Where the browser can't write the clipboard (an app's built-in
  browser), the text comes up selected for ⌘C.
- Click a pull request's CI, or the arrow at the end of its row, for its checks, reviews, links and copy buttons.
  Only the latest run of each check counts: older runs on the same commit (re-runs, cancelled duplicates) are
  left out, so a check that failed and then passed shows as passing.
- Below 1100 px wide (e.g. a side pane) the sidebar becomes a repository select and each row's status sits
  under its title.
- `/` focuses the filter, and `r` refreshes. The list refreshes itself every two minutes while the tab is open.

## How it works

- `src/github.ts` reads the accounts from `gh auth status` and each account's token from `gh auth token`. The
  tokens stay in the server process: they never reach the page or a log.
- `src/prs.ts` asks GitHub's GraphQL search for the pull requests in the tracked repositories, up to 12
  repositories per query, and reduces each one to what the page shows.
- `src/server.ts` serves the page and a small JSON API on `127.0.0.1` only. It answers from its cache at once
  and refreshes behind it, warms the open views at start, and the page keeps the last answer per view in the
  browser, so it paints before GitHub answers. It answers only requests addressed
  to localhost, and takes changes only from its own page (same origin, JSON body), so other sites open in the
  browser can't read or change anything through it.
- The tracked repositories are kept in `~/.config/pr-dashboard/state.json` (`$PRDASH_HOME` moves it).
- `src/web/` is the page: plain TypeScript and CSS, bundled by Bun. It has no dependencies.
