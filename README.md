# pr-dashboard

A local dashboard of your GitHub pull requests across every account you use (each account `gh` is signed in to,
or the tokens you give it). For each pull request
it shows the review decision and reviewers, CI (failed, running, cancelled, passed, with links to each check),
comments, unresolved review threads, the next step it needs (fix CI, resolve threads, wait for review, merge it…),
and what it depends on: the PR it is stacked on, and any you add. An overview sums up what needs you, and groups follow one change across
repositories until it ships.

## Run it

It's a [Bun](https://bun.sh) server with no packages to install. Run it with Homebrew, from a clone, as a
container, or as a background service; it serves http://localhost:4280 in each case.

### With Homebrew

```bash
brew install shivamdevs/tap/pr-dashboard
brew services start pr-dashboard
```

This installs Bun (Homebrew's `bun`) if needed, and two commands: `pr-dashboard` runs the server, and `pr-dashboard-mcp` is the
stdio bridge for [MCP clients](#use-it-from-claude-and-other-agents-mcp). `brew upgrade` moves it to new releases.

### From a clone

Needs Bun 1.2 or newer, and a GitHub login: [gh](https://cli.github.com), git's credential helper, or tokens
(see [Accounts](#accounts)).

```bash
git clone https://github.com/shivamdevs/pr-dashboard && cd pr-dashboard
bun run start
```

`bun run dev` reloads as you edit. Check out a [release](https://github.com/shivamdevs/pr-dashboard/releases)
tag for a fixed version.

### With Docker

Images for linux/amd64 and linux/arm64 are on `ghcr.io/shivamdevs/pr-dashboard`, tagged with each release
(`0.2.0`, `0.2`, `latest`).

A container can't use your gh login (on macOS gh keeps tokens in the keychain), so give it tokens in a file, one
per line. Using gh's own tokens for each account:

```bash
mkdir -p ~/.config/pr-dashboard
(umask 077; for u in $(gh auth status --json hosts --jq '.hosts["github.com"][].login'); do gh auth token --user "$u"; done > ~/.config/pr-dashboard/tokens)
```

```bash
docker run -d --name pr-dashboard --restart unless-stopped -p 127.0.0.1:4280:4280 -v pr-dashboard:/data -v ~/.config/pr-dashboard/tokens:/run/secrets/tokens:ro ghcr.io/shivamdevs/pr-dashboard
```

Tracked repositories and groups go in the `pr-dashboard` volume. To keep using the ones from a clone, mount the
folder instead: `-v ~/.config/pr-dashboard:/data` (the tokens file is then already in it, and can be pointed at
with `-e PRDASH_TOKENS_FILE=/data/tokens`). Publish the port on `127.0.0.1` only: anyone who can reach the
dashboard can read what the tokens can. `docker build -t pr-dashboard .` builds the image from a clone.

### As a background service with alm

[alm](https://github.com/shivamdevs/alm)'s `serve` can run it in the background: it clones the repo, checks out
the newest release and keeps it running. [`scripts/prm.sh`](scripts/prm.sh) wraps that as `prm` (needs alm, bun,
gh and jq); `ln -s "$PWD/scripts/prm.sh" ~/.config/alm/scripts/prm.sh` adds it to alm.

```bash
prm up        # start the newest release → http://localhost:4280 (and https://pr.git through alm proxy)
prm up main   # switch to a branch, tag, pull request (pr:12) or folder (.); your data stays
prm update    # move to the newest release, from whatever is running
prm open      # start it if needed and open it
prm down      # stop it
prm status    # running? which version, and what it tracks
prm logs -f
```

That's `alm serve start github.com/shivamdevs/pr-dashboard@release:latest --name prm --port 4280` underneath.
`prm restart` and `prm open` keep whatever is running (restart after changes to a folder); a plain `prm up` or
`prm update` goes back to the newest release.

### Accounts

It talks to GitHub's REST and GraphQL APIs itself, so it needs only a token per account. It takes them from the
first of these that has any:

1. `PRDASH_TOKENS`: tokens separated by commas, spaces or new lines.
2. `PRDASH_TOKENS_FILE`: a file with one token per line (`#` starts a comment). The image sets it to
   `/run/secrets/tokens`; a missing file is skipped.
3. gh: every account `gh auth status` lists, with `gh auth token`.
4. `GH_TOKEN` or `GITHUB_TOKEN`.
5. git: the github.com login git's credential helper holds (osxkeychain, Git Credential Manager, libsecret, a
   store file…). It's asked without prompting, so nothing pops up; one account.

With tokens, each one names its own account, and the first is the default. A token needs `repo` and `read:org`
(classic), or read access to pull requests, checks, contents and metadata (fine-grained). gh is optional: it's
just the easiest way to have several accounts.

### Settings

| Variable | Default | |
| --- | --- | --- |
| `PORT` | `4280` | |
| `PRDASH_BIND` | `127.0.0.1` (`0.0.0.0` in the image) | the address to listen on |
| `PRDASH_HOME` | `~/.config/pr-dashboard` (`/data` in the image) | where `state.json` is kept |
| `PRDASH_HOSTS` | | extra host names it answers to, e.g. `pr.example.test` behind a proxy |
| `PRDASH_TOKENS`, `PRDASH_TOKENS_FILE` | | see [Accounts](#accounts) |

### Releasing

**Actions → Release → Run workflow**, then pick `patch`, `minor` or `major`; or push a `v*` tag. The workflow
checks the build, tags the commit, publishes a GitHub release with generated notes, publishes the formula to
[shivamdevs/homebrew-tap](https://github.com/shivamdevs/homebrew-tap) (needs the `TAP_DEPLOY_KEY` secret), and
pushes the image to ghcr.io. The Display menu (top right) shows the version that's running.

## Using it

Each view has its own address, so a reload or a shared link opens the same thing:

| Path | What it shows |
| --- | --- |
| `/` | **Overview**: how many PRs need you, are ready to merge, wait on others, and merged in the last four weeks; the one PR to do next and what it unblocks; your groups and what each needs; the rest of your to-do list; and what happened this week. |
| `/prs?…` | **Pull requests**: a table with views, filters and sorting in the address. |
| `/groups` | **Groups**, archived ones folded away, plus suggested groups. |
| `/groups/<id>` | One group's PRs in merge order, or in your own order. |
| `/repos` | The tracked **repositories**, which account reads each, adding and removing them. |

Add `?pr=owner/repo#1` to the table or a group and the PR opens beside the list, with its next step, review,
checks, threads, branch, what it depends on and what needs it, and any alm preview or server running its branch
on this Mac.

- **Header**: says what it's doing while it loads ("Updating your pull requests", "Checking CI and reviews"),
  when it last updated, or what didn't load. Click it to update from GitHub. **Go to** (⌘K) finds any PR,
  group or page. **Display** shows or hides drafts and bots everywhere, picks a light, dark or system theme,
  and lists your gh accounts and the version.
- **Pull requests**: **All**, **Needs you**, **Ready**, **Waiting** and **Drafts**, each with its count; **Mine**
  or **Everyone**; open, merged or closed; filters by repository, group and author; search; and sorting by any
  column. Tick rows (or press Space) to copy their URLs, add them to a group, or remove them from a group they
  share.
- **Groups** follow one change across repositories, like an API PR, the web PR that uses it and the docs PR. A
  group lists its PRs in **Merge order** (what others depend on comes first) or **Custom** order: drag a row by
  its handle, or press ↑ ↓ on the handle, or ⌥↑ ⌥↓ on a row. Each row says what it needs next and which PR to
  merge next. **Copy URLs** copies a bullet list of PR links. **Add PR** takes a search or a pasted link. The ✕
  on a row, the ✕ beside a group's name on an open PR, or ⌫ removes a PR from the group, after asking. The **⋯** menu renames,
  describes, archives or deletes it (after a confirmation). **Suggested** groups come from open PRs in
  different repositories that share a branch name or a ticket key like `ABC-123`. Groups live in the same
  `state.json` as the tracked repositories.
- **Dependencies**: a PR can depend on others that have to merge first. A stack is found by itself (a PR based on
  another PR's branch; shared branches like `main`, `dev` or `release/…` don't count). Add others, in any
  repository, with **Add** under **Depends on** on an open PR, or `d`. A PR that's ready but still waits for
  another says **Merge #12 first** and doesn't count as needing you. Circles are refused, and a dependency closed
  without merging no longer holds a PR up.
- Removing anything (a PR from a group, a dependency, a group, a tracked repository) asks first. Adding,
  moving, renaming and archiving happen at once and say what they did, with **Undo**.
- Only the latest run of each check counts: older runs on the same commit (re-runs, cancelled duplicates) are
  left out, so a check that failed and then passed shows as passing. A run whose only bad checks were cancelled
  says **Re-run cancelled checks**.
- **Keys** (`?` lists them): `1`–`4` switch page, `/` filters (then ↓ into the list), `r` updates, ↑ ↓ or `j` `k`
  move, `Home` `End` jump, `↵` opens a PR beside the list (and again opens it on GitHub), `o` opens it on
  GitHub, Space or `x` selects, ⇧↑ ⇧↓ select more, ⌘A selects all, `c` copies the link (or the selected ones),
  `g` adds to a group, `d` adds a dependency, ⌫ removes from the group, ⌥↑ ⌥↓ move within a group, and `Esc`
  steps back. The page updates itself every two minutes while it's in front.
- Where the browser can't write the clipboard (an app's built-in browser), the text comes up selected for ⌘C.

## Use it from Claude and other agents (MCP)

The dashboard is an [MCP](https://modelcontextprotocol.io) server, so Claude (or any MCP client) can read your
pull requests and keep your groups up to date: "group the notification PRs across rekori and opencontroller",
"what's left in the Core group?", "archive the groups that shipped".

| Tool | What it does |
| --- | --- |
| `list_groups` | groups with status, progress and what each open PR needs next (`include_archived`) |
| `get_group` | one group in full: each PR's state, review, CI and next step |
| `create_group` | a new group, optionally with PRs |
| `add_to_group`, `remove_from_group` | change a group's PRs (`owner/repo#123` or PR URLs, any state) |
| `update_group` | rename, describe, reorder, choose the sort, archive or bring back |
| `set_dependencies` | which PRs must merge before one (stacks are found by themselves) |
| `delete_group` | delete for good (returns what it deleted; archiving is usually better) |
| `list_pull_requests` | PRs in the tracked repos: state, mine or all, repository, search, `ungrouped`, drafts, bots |
| `suggest_groups` | open PRs across repositories that share a branch name or ticket key |
| `list_repositories` | the tracked repositories and the account each is read as |

Groups are named by id or by name. Changes show on the page at its next refresh (or press `r`).

**Claude Code**, and other clients that speak Streamable HTTP, connect to the running dashboard:

```bash
claude mcp add --transport http --scope user pr-dashboard http://localhost:4280/mcp
```

**Claude Desktop**, and other clients that start a command, use the stdio bridge in `src/mcp-stdio.ts`. It
passes messages to the running dashboard (`PRDASH_URL`, default `http://127.0.0.1:4280`). In
`claude_desktop_config.json`, with the full path to bun (`which bun`) and to your clone:

```json
{
  "mcpServers": {
    "pr-dashboard": { "command": "/opt/homebrew/bin/bun", "args": ["/path/to/pr-dashboard/src/mcp-stdio.ts"] }
  }
}
```

With Docker, the bridge is in the image: `"command": "docker", "args": ["exec", "-i", "pr-dashboard", "bun",
"src/mcp-stdio.ts"]`.

`/mcp` answers only local requests, like the rest of the dashboard: another site open in the browser can't call
it. Anything that can reach it can change your groups, but nothing it offers changes a pull request or GitHub.

## How it works

- `src/github.ts` finds the accounts' tokens (given tokens, gh, `GH_TOKEN` or git's credential helper) and calls
  GitHub's APIs with them. The
  tokens stay in the server process: they never reach the page or a log.
- `src/prs.ts` loads in two steps. The list is one quick GraphQL search for the tracked repositories (title,
  branches, author, labels, size: about a second for 70 PRs). Each PR's details (reviews, CI checks, threads,
  merge state) cost far more, so they are looked up by number, a few PRs per query, and kept per PR. A PR's
  details are fetched again only when it changed, while its CI runs or GitHub is still checking it, or after
  10 minutes; merged and closed PRs keep theirs. At most 6 calls per account go to GitHub at once, and list
  searches go ahead of detail lookups.
- The page shows the list as soon as it arrives, with "Loading" where details are still to come, and asks for
  the missing details 6 PRs a request, 4 requests at a time: first the PRs on screen (the filtered list, the
  group you're looking at), then ones whose CI is running, then the newest. Each batch is drawn as it lands.
  Groups' PRs are looked up the same way (any state, any repository a signed-in account can read).
- `src/server.ts` serves the page and a small JSON API, on `127.0.0.1` unless `PRDASH_BIND` says otherwise. It answers from its cache at once
  and refreshes behind it, warms the open views (details included) at start, and the page keeps the last answer per view in the
  browser, so it paints before GitHub answers. It answers only requests addressed
  to localhost (or a name in `PRDASH_HOSTS` or the `hosts` file next to `state.json`), and takes changes only from its own page (same origin, JSON body), so other sites open in the
  browser can't read or change anything through it.
- The tracked repositories, the groups and the dependencies you add are kept in `~/.config/pr-dashboard/state.json` (`$PRDASH_HOME`
  moves it).
- `src/web/` is the page: plain TypeScript and CSS, bundled by Bun, with no dependencies. `app.ts` draws every
  view, holds the keys and the **Go to** palette, and makes each change (asking first for a removal, with Undo for the rest); `data.ts` loads and
  caches; `picker.ts` is the **Add repositories** dialog. `model.ts` (what each PR's state means, dependencies,
  group progress, suggestions) is shared with the server.
- `src/running.ts` finds alm previews and servers on this machine and the branch each runs, for **Running on
  this Mac** on an open PR. Without alm (in Docker, say) it finds none.
- `src/mcp.ts` is the MCP server at `/mcp` (JSON-RPC over HTTP, plain JSON answers, no sessions);
  `src/mcp-stdio.ts` bridges it to stdio.
