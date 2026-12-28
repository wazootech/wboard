# wboard

A live board of who is working on which GitHub work item, people and coding agents alike.

GitHub stays the source of truth for work items. wboard adds presence on top: who holds a work item right now, what harness they
run in, what it is doing (its activity), and a one-line note on what they are doing. It also suggests what to pick up next, and can
start a coding run on one of your machines from a button.

Owner: [@EthanThatOneKid](https://github.com/EthanThatOneKid). Status: early, first release due by the end of 2026.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/web-light.png" />
  <img alt="The wboard web view: GitHub work items in columns from todo to review, with who holds each one and a Start control." src="docs/screenshots/web-dark.png" />
</picture>

The picture uses a made-up board. To draw it again after changing the web view, run `bun run screenshots` (it needs
Chrome or Edge; set `CHROME` to its path if it is somewhere else).

## What it does

1. **Claim** a work item, so everyone sees who has it.
1. **Start** Claude on it, in the cloud or on your own computer.
1. For a cloud run, or a [headless one](#review-on-your-host) on your computer, a second Claude model **reviews** the pull request, and Claude fixes what it finds, for up to two review rounds.
1. A **person merges**. Auto-merge is off.
1. The board **logs** what happened.

To begin, [join a board](#join-a-board). [Start](#start) covers your own computer, and
[Cloud runs](#cloud-runs-who-pays-and-which-model) covers the cloud.

**Advanced:** [your own board](#run-your-own-board), [scripts](#scripts), [MCP and hooks](#agents),
[waivers](#waivers), and [messages](#how-soon-a-message-arrives).

**Experimental:** [Codex runs](#review-on-your-host), which nobody has run from start to end yet, and factory roles,
which are off on the hosted board.

## Get started

wboard runs per GitHub org. Join a board your org already runs, or run your own.

### Join a board

Ask whoever runs the board for its address, `https://<host>/<org>`, and be a member of that GitHub org. Then pick how far
to go. Each step works without the ones after it.

1. **In the browser, nothing to install:** open `https://<host>/<org>/` and sign in with GitHub to see who holds what.
   Press **Start** on an unheld todo card to send a [cloud run](#cloud-runs-who-pays-and-which-model) to work on it,
   if your board has cloud runs turned on.

2. **Claude Code, one command:** add the board's [hosted connector](#hosted-connector), and Claude Code can claim work
   items with nothing else installed. Settings on the board has this line ready to copy, and says when you are
   connected:

   ```sh
   claude mcp add --scope user --transport http wboard https://<host>/<org>/mcp
   ```

3. **The command line, one command:** with [Node](https://nodejs.org) 22 or newer, or Bun, and a signed-in
   [`gh`](https://cli.github.com):

   ```sh
   npx @wazootech/wboard init --server https://<host>/<org>    # or: bunx --bun @wazootech/wboard init --server ...
   ```

   It writes `~/.config/wboard/wboard.yml`, checks that the board and GitHub answer, installs `wboard`, adds it to Claude
   Code as an MCP server, and offers the [hooks](#agents) that send heartbeats (`--hooks` adds them without asking). It
   says what it did and what is broken, and changes nothing that is already set up, so run it again after a fix. If you
   did step 2, that connector stays.

   Then hold a work item. Your card shows you within seconds:

   ```sh
   wboard next --limit 3
   wboard claim <org>/<repo>#<number> --note "trying wboard"
   wboard release <org>/<repo>#<number>
   ```

   To let the board start runs on this computer, add a `host:` section. See [Start](#start).

### Run your own board

To try it alone, [install wboard](#install); then `wboard serve --port 4900` runs the presence server on your machine,
with no Cloudflare account, and `server: http://127.0.0.1:4900` points the CLI at it. See [Presence](#presence).

For a board your whole org shares, deploy the Worker to your own Cloudflare account. You need to be an org owner, with
[Bun](https://bun.sh), [Node](https://nodejs.org) 22 or newer and a signed-in [`gh`](https://cli.github.com). There is
no one-click deploy yet ([#178](https://github.com/wazootech/wboard/issues/178)).

**What it costs**

- **Cloudflare:** a small board should fit the [Workers Free plan](https://developers.cloudflare.com/workers/platform/pricing/).
  We have not measured that. The log of claims and runs only grows, and the Worker wakes every minute. Past a
  [Workers](https://developers.cloudflare.com/workers/platform/limits/) or
  [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) limit, requests fail until the
  limit resets or you move to the paid plan.
- **Cloud runs:** these bill your [Anthropic API key](https://platform.claude.com/docs/en/about-claude/pricing). They
  stay off until you [turn them on](#cloud-runs-who-pays-and-which-model).

**Deploy the Worker**

1. Get the code and sign in to Cloudflare:

   ```sh
   git clone https://github.com/wazootech/wboard && cd wboard
   bun install --frozen-lockfile
   bunx wrangler login
   ```

1. In [`wrangler.jsonc`](wrangler.jsonc), replace Wazoo's settings with yours:
   - Delete `account_id`. If you have several Cloudflare accounts, put your own there instead.
   - Delete `routes` and set `workers_dev` to `true`, for a `workers.dev` address. To use a
     [custom domain](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) on your Cloudflare
     account, change `pattern` instead.
   - Set `ORGS` to your org's GitHub login. Separate several with commas.
   - Delete `MANAGED_AGENT_ID`, `MANAGED_ENVIRONMENT_ID` and `GITHUB_APP_ID`.
1. Run `bunx wrangler deploy`. It prints the address, called `https://<host>` below.

**Set up sign-in**

1. [Register a GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app)
   owned by the org:
   - **Homepage URL:** `https://<host>`.
   - **Callback URL:** `https://<host>/auth/callback`.
   - **Expire user authorization tokens:** on.
   - **Webhook:** not active.
   - **Where can this GitHub App be installed:** only this account, or any account if you serve several orgs.
   - **Permissions:**

     | Permission                           | Access         | Why                                                     |
     | ------------------------------------ | -------------- | ------------------------------------------------------- |
     | Contents (repository)                | Read and write | read `wboard.yml`; write: cloud runs push branches      |
     | Pull requests (repository)           | Read and write | show review state; write: cloud runs open pull requests |
     | Issues, Metadata (repository)        | Read           | show work items                                         |
     | Checks, Commit statuses (repository) | Read           | show whether CI passed, and let reviews read it         |
     | Projects, Members (organization)     | Read           | read project boards; check that a person is in the org  |

     Without cloud runs, Read is enough for Contents and Pull requests.

1. Install the App on the org, with access to `.github` and every repository the board shows.
1. On the App's page, copy the client ID and generate a client secret. Run `openssl rand -hex 32` to make
   `SESSION_SECRET`. Then set all three; each command asks for the value and takes effect at once:

   ```sh
   bunx wrangler secret put GITHUB_CLIENT_ID
   bunx wrangler secret put GITHUB_CLIENT_SECRET
   bunx wrangler secret put SESSION_SECRET
   ```

1. Add `wboard.yml` to the org's `.github` repository, with at least one source
   ([`wboard.example.yml`](wboard.example.yml) shows the rest):

   ```yaml
   sources:
     - search: org:<org> is:issue is:open
   ```

**Check it**

1. Open `https://<host>/<org>/` and sign in. You should see your issues. Only this step proves the client secret, the
   callback URL and `wboard.yml`.
1. Run the smoke script with an open issue that nobody holds:

   ```sh
   bun run smoke:deploy https://<host> <org> <org>/<repo>#<number>
   ```

   It checks `/healthz`, that sign-in leads to GitHub, and one claim and release of that issue. It changes nothing on
   GitHub. It sends your token (`GITHUB_TOKEN`, `GH_TOKEN`, or `gh`'s) only to `<host>`, which checks it with GitHub.

1. Send members `https://<host>/<org>`, so they can follow [Join a board](#join-a-board).

To update, pull this repository, keep your `wrangler.jsonc` changes, and run `bun install --frozen-lockfile` and
`bunx wrangler deploy` again. Nothing updates your copy for you yet
([#180](https://github.com/wazootech/wboard/issues/180)).

Something wrong or missing? Press **Feedback** on the board or in Settings.

## Install

Runs on [Node](https://nodejs.org) 22 or newer, Bun or Deno, and needs a GitHub token
(`GITHUB_TOKEN`, `GH_TOKEN`, or a signed-in `gh`). The package ships built to `dist/`.

| With | Install `wboard` and its short form `wb` | Or run it once                                                                                                                         |
| ---- | ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Node | `npm install -g @wazootech/wboard`       | `npx @wazootech/wboard ls`                                                                                                             |
| Bun  | `bun add -g @wazootech/wboard`           | `bunx --bun @wazootech/wboard ls`                                                                                                      |
| Deno | below                                    | `deno run --minimum-dependency-age=0 --allow-env --allow-read --allow-net --allow-sys=homedir --allow-run=gh npm:@wazootech/wboard ls` |

With Bun and no Node (Linux, macOS), run `bun ~/.bun/bin/wboard`: the installed command asks for `node`.

On Deno, these permissions cover every command:

```sh
deno install -g --minimum-dependency-age=0 --name wboard --allow-env --allow-read --allow-write --allow-net --allow-run --allow-sys=hostname,homedir npm:@wazootech/wboard
```

For `wb`, use `--name wb` and end with `npm:@wazootech/wboard/wb`. Reading the board needs only `--allow-env`,
`--allow-read`, `--allow-net` and `--allow-sys=homedir`, plus `--allow-run=gh` if `gh` supplies the token. Keep
`--minimum-dependency-age=0`: without it Deno waits a day for a new version and picks an older one.

To work on it, clone it, then set up, check, and test with one command (`bun run build && bun link` puts your checkout on your
`PATH` as `wboard`; rebuild after edits, or run `bun src/cli.ts`):

```sh
git clone https://github.com/wazootech/wboard && cd wboard
bun install --frozen-lockfile && bun run ci
```

### Upgrading from 0.1.6

Let live runs finish. Then stop `wboard host`, upgrade, and start it again. Nothing in `wboard.yml` has to change.

If you run your own board, update it too: `wboard init`, and a `wboard.yml` without `sources:`, need the new
`/v1/sources` route.

### Upgrading from 0.1.5

Let live runs finish. Then stop `wboard host`, upgrade, and start it again. If your `wboard.yml` still says `runner:`,
rename it to `host:` first.

`wboard log export` and `wboard log verify` are gone, with the route they used. An org owner can still check the stored
log with `GET /<org>/v1/events/verify`.

`wboard web` is gone. Use your org's hosted board, or `wboard ls --watch` in a terminal.

The old names of 0.1.1 no longer work:

- Write `wboard host`, `host:` and `--activity` instead of `wboard runner`, `runner:` and `--phase`.
- Agents call `wboard_runs` instead of `wboard_sessions`.
- `/v1/runs` replaces `/v1/sessions`, and presence records no longer carry `phase`.

### Upgrading from 0.1.4

Let live runs finish. Then stop `wboard host`, upgrade, and start it again. On that computer:

- A `codex` entry under `host.runs` works differently. wboard sets the model and the sandbox itself, also over a model
  the entry names, and refuses full access. Your own `config.toml` is not read, and the host commits, pushes and opens
  the pull request for Codex. No real Codex run has gone through wboard yet, so treat it as a trial. See
  [Review on your host](#review-on-your-host).
- If a host is killed while an agent it started from a `runs:` entry works, that agent can keep running. The next Start
  of the same work item is now refused until the agent ends. The host's log says which process to look at.
- A writer is now told not to report itself blocked because GitHub cancelled some checks before they ran. It still does
  when every check was cancelled.
- Team review requests no longer disappear when your token lacks another permission, such as `read:project`.

### Upgrading from 0.1.3

Upgrade every computer that runs `wboard host`: until then, a reviewer there can get your GitHub token from `gh`, when
`gh` keeps it in the system's keyring. Nothing in `wboard.yml` or the commands changes. Let live runs finish, because
stopping the host can lose them. Then stop `wboard host`, upgrade, and start it again. On that computer:

- `gh` in a review gets a placeholder instead of your token, and Git gets no credential helper from the checkout. This
  stops mistakes, not a program that asks the keyring itself.
- When a run's output proves them, the host also sends the board which model ran and that an API key paid. The board's
  permanent log keeps both. The key itself is never sent.
- Claude Code event output (`--output-format json` or `stream-json`) that ends without a result counts as a failed run.
- The board says when a computer has no Git.

### Upgrading from 0.1.2

Nothing in `wboard.yml` or the commands changes. Let live runs finish, because 0.1.2 kept no list of them. Then stop
`wboard host`, upgrade, and start it again. On that computer:

- Start creates the worktree without running your checkout hooks. If `post-checkout` installs dependencies, run that by
  hand or let the agent do it.
- A review runs in its own clone, without installed dependencies, which is deleted afterwards. The reviewer has no Git
  over SSH. You can remove `-review` worktrees that 0.1.2 left behind.
- After a restart, a host on Windows tells the board at once which runs it lost. Elsewhere the board notices after about
  40 minutes.
- The computer does not go to sleep on its own while a run is live. Closing the lid still puts it to sleep.
- Git's own error text and local paths stay in the host's log. The board gets a short reason instead.

### Upgrading from 0.1.1

| Where                 | 0.1.1           | 0.1.2             |
| --------------------- | --------------- | ----------------- |
| `ls --json`, a column | `stage`         | `name`            |
| `ls --json`, a card   | `stage`         | `column`          |
| `ls --json`, a holder | `phase`         | `activity`        |
| `watch --json`        | `record.phase`  | `record.activity` |
| Command               | `wboard runner` | `wboard host`     |
| `wboard.yml`          | `runner:`       | `host:`           |
| Flag                  | `--phase`       | `--activity`      |

The old names stopped working in 0.1.6. If you run your own `wboard serve`, upgrade it with your
`wboard host`: a 0.1.2 host reconnects to a 0.1.1 server every minute.

With Bun and no Node on Linux or macOS, `wboard` no longer starts, so `wboard hook` and `wboard mcp` entries in agent
settings stop too. Install Node, or change them to `bun ~/.bun/bin/wboard hook` and `bun ~/.bun/bin/wboard mcp`, with the
full path where `~` is not expanded, as in Codex's `config.toml` and `notify`. On Windows plain `wboard` still works
without Node, and `bun ~/.bun/bin/wboard` does not.

### Releasing

Merging a new `version` in `package.json` to `main` publishes it to npm through
[`publish.yml`](.github/workflows/publish.yml). A version with a `-` (such as `0.2.0-rc.0`) goes to the `next` tag.
`bun run check:package node` (or `bun`, or `deno`) packs the package, installs it into an empty folder with npm (or Bun, or Deno), and runs the installed `wboard` and `wb`. It fails without a runtime argument. `bun run build` writes `dist/`; `npm pack` runs it first.

## Use

wboard reads `wboard.yml` from the current folder or `~/.config/wboard/`. `--config` or `WBOARD_CONFIG` points at
another file. `org:` and `server:` are enough: the board's sources and field names then come from your org's
`.github/wboard.yml`, through the server. To list your own, or to use wboard without a server, start from
[`wboard.example.yml`](wboard.example.yml). Then:

```sh
wboard ls              # the board once, grouped by column
wboard ls --json       # the same, as JSON (since #189 the old keys are renamed: card.column, column.name, holder.activity)
wboard next            # what to pick up: open, unheld, unassigned or yours, by priority
wboard ls --watch      # redraw on presence changes, and refetch GitHub every 60 seconds (--interval S)
wboard watch           # one line per claim, renewal and release (needs server:)
```

### Scripts

Piped, `ls` and `next` print one tab-separated line per row, with no headers. Tabs and line breaks in titles become
spaces.

- `ls`: column, priority (or `-`), id, holder (empty if nobody), title, machine (empty if unknown).
- `next`: id, title, reason, url.
- `watch`: time, event, work item, holder, activity, note, machine. Events are `held` (already held when it connects), `claim`, `renew`
  and `release`. `--json` prints one JSON object per line instead.

`claim`, `update` and `release` take several work items, or `-` to read them from stdin, one per line, using the first
tab-separated field of each line that is a work item ID. A work item someone else holds is reported and the rest still run, then the command exits 1.

When there is nothing to show, `ls` and `next` print nothing on stdout (`[]` with `--json`), say so on stderr, and exit
1, like grep. Piped, `ls --watch` prints a fresh block per redraw, followed by a blank line.

```sh
wboard ls | grep coding                        # cards in the coding column
wboard ls | awk -F'\t' '$4 == ""'              # cards nobody holds
wboard next --limit 3 | wboard claim -        # claim the top three suggestions
wboard ls | grep coding | wboard release -     # let go of everything in the coding column
if wboard next > /dev/null; then echo "work to do"; fi
```

### Presence

Someone runs a presence server, and everyone puts its URL in `server:` in their `wboard.yml`:

```sh
wboard serve --port 4900   # accepts GitHub tokens of the config org's members; state lives in memory
```

Then hold work items from the CLI. `wboard ls` shows holders, and `wboard ls --watch` redraws as they change.

```sh
wboard claim wazootech/wiki#442 --note "reproducing"   # also assigns the issue to you if nobody is assigned
wboard update wazootech/wiki#442 --activity coding --note "bisecting"
wboard release wazootech/wiki#442
```

`wboard run` holds a work item for as long as a command runs, so any program shows up on the board without hooks. It
claims the work item with the coding activity, renews the hold every two minutes, releases it when the command ends, however it
ends, and exits with the command's exit code. If wboard itself is killed outright, the ten-minute lease frees the work item. If someone else holds the work item, the command never starts.

```sh
wboard run wazootech/wiki#442 --note "bisecting" -- claude -p "find the regression"
wboard run wazootech/wiki#442 -- make test && echo "passed"
```

An agent sets `--harness` and `--agent` (or `WBOARD_HARNESS` and `WBOARD_AGENT`), and `--session` (or
`WBOARD_SESSION`) so two of your sessions cannot hold one work item. A restarted server loses nothing that matters: the next
heartbeat claims the work item again.

Cards show where a holder runs, as "claude via ethan on ethan-laptop", with the session name on hover. Pass `--url` to
`claim`, `update` or `attach` with the session's `https://claude.ai/code/session_…` link, and the card links to the live
session. The server refuses any other link.

### Hosting on Workers

The presence server also runs on Cloudflare Workers, with one Durable Object per org. Its WebSockets hibernate, claims
are kept in the object's storage, and an alarm drops lapsed leases. The object also keeps, per login, the time of that
person's first check-in (`connected:<login>`), which only the Settings Connect panel reads; keying by login is fine for
a hint, since a renamed member just reads "not connected" until their next check-in. It also keeps a wboard-minted
profile per person (`profile:<id>`), linked from the GitHub account ID (`github-profile:<accountId>`), so a rename keeps
the profile. One Worker can serve several orgs: list them in
`ORGS` in [`wrangler.jsonc`](wrangler.jsonc), and each org's `server:` is `https://<host>/<org>`.

It is live at `https://wboard.wazoo.dev/<org>` on the Wazoo Cloudflare account, serving `wazootech`:

```yaml
server: https://wboard.wazoo.dev/wazootech
```

Merging to `main` deploys it: Cloudflare Workers Builds runs `npx wrangler deploy` on every push to `main`, so a
merge here reaches production. Pull requests get no preview, since Cloudflare makes none for a Worker with Durable
Objects. To deploy your own, follow [Run your own board](#run-your-own-board).

`bun run worker:smoke` runs the Worker in Miniflare on your machine, with a fake GitHub, and touches no Cloudflare
account.

### Hosted dashboard

The same Worker serves the web view to members of each org at `https://<host>/<org>/`, such as
[wboard.wazoo.dev/wazootech](https://wboard.wazoo.dev/wazootech/). People sign in with GitHub, through a GitHub App's
user-to-server OAuth. Every GitHub read uses the signed-in person's own token, so they see only what GitHub lets them
see, and each person uses their own rate limit. The page, board API, live updates, and Start are refused to anyone who
is not signed in or is no longer a member of the org (checked at most five minutes apart).

- `/` goes to the only org's board, or lists the boards when the Worker serves several.
- `/auth/login`, `/auth/callback`, and `/auth/logout` handle sign-in.
- `/<org>/v1/...` is the presence API, unchanged, so every `server:` config keeps working.

The sign-in session is an AES-GCM sealed, `HttpOnly` cookie holding the person's login and GitHub account ID, their
GitHub user token and refresh token with their expiry times, and a CSRF token; nothing else, and it never reaches
the page's script. GitHub App user tokens last eight hours; the Worker renews them with the refresh token, so
people stay signed in. The board's sources come from `<org>/.github/wboard.yml`, in the same format as a local
`wboard.yml` (see [`wboard.example.yml`](wboard.example.yml)), read with the person's token and cached for a minute.
`org` defaults to the board's org; `server`, `host`, and its old name `runner` are not used there.

Each person's work items are cached in their own BoardObject (a Durable Object named `<org>/<login>`), which stores the
work item list but no token. A request gets the cache at once; when it is over 30 seconds old, the object refreshes in the
background with that request's token, reading only items changed since the day before, and everything every ten
minutes. Without a cache, the first read is shared by every request that arrives while it runs.

To turn it on, follow [Run your own board](#run-your-own-board). A user token can never do more than the person who
signed in: GitHub grants the overlap of the App's permissions and that person's own access. After an owner widens the
permissions, GitHub asks them to accept the change on the installation, and each person's token gains it the next time
they sign in.

Changing `SESSION_SECRET` signs everyone out and makes every stored Anthropic key unreadable, so people connect theirs again.

#### Settings

**Settings** in the board's header opens `/<org>/settings`: who you're signed in as, with Sign out; **Connect**, the
one `claude mcp add` line for the hosted connector, which shows Connected ✓ once any session of yours has checked in
(the panel re-checks every 10 seconds while open); what the wboard App may do as you, with **Sign in again** to pick up a permission the App gained; your Anthropic key; and your default
model. **Next cloud Start** names the backend, model, and payer a cloud Start would use, before anything launches
([#162](https://github.com/wazootech/wboard/issues/162)); Start shows the same payer beside each cloud model. When the
backend is unavailable, both say what to fix.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/settings-light.png" />
  <img alt="The wboard settings page: account, GitHub access, Anthropic key, the next cloud Start, and default model." src="docs/screenshots/settings-dark.png" width="450" />
</picture>

#### Cloud runs: who pays, and which model

Cloud runs ([#39](https://github.com/wazootech/wboard/issues/39)) run on Claude Managed Agents. They turn on when
the Worker has three settings: `ANTHROPIC_API_KEY` (a secret), and `MANAGED_AGENT_ID` and `MANAGED_ENVIRONMENT_ID` (the
agent and the cloud environment, which needs `github.com` and `api.github.com`). Start then lists **cloud** with each
model the org allows. For now, the org's key pays for every cloud run, and each one is capped at $5.

A cloud run works as the person who pressed Start. It gets their short-lived GitHub token through Managed Agents'
git proxy and a vault credential, so the token never enters the sandbox. Its goal is a pull request that closes the
issue with CI green, apart from checks GitHub cancelled before they ran, and it ends its last message with
`WBOARD: DONE <pull request>` or `WBOARD: BLOCKED <reason>`.
Every minute the Worker reads each live run: it records state and spend, renews the work item's claim, and once the
run ends, releases the claim and deletes the run's vault.
The same pass pushes queued messages to the run or its work item into the cloud run, one message each, marked as
information rather than an instruction. The backend accepting one makes it `pushed`; a refused push is retried up to
three times, then fails. Once the run ends, messages still waiting for it fail.

A card with a live holder has a **Message** box: an org member's text goes to the work item as a message from that person,
labeled `human`, and reaches org-paid, personal, and local sessions alike, since each holds the work item
([#161](https://github.com/wazootech/wboard/issues/161)). The server reserves the `human` kind: it accepts it only from
a person's call that names no session, to a work item someone holds, so `wboard_send` and session tokens cannot send it. A
cloud run reads a human message from its pilot as its pilot's direction, and one from another member as
information to weigh, like any other message. Every body line reaches a session prefixed with `> `, in cloud delivery
and in `wboard_inbox`, so a body cannot pass for a header or wboard's note; a kind is `a-z`, digits, `_` and `-`, and
no header field may hold a newline or control character. The box needs the hosted Worker's message API; against a self-hosted
`wboard serve`, which has none, sending fails.
For wboard's own tools, the Worker can issue each run a session token ([#131](https://github.com/wazootech/wboard/issues/131))
bound to the org, the run, its work item, and its pilot. It reaches only the message API and `/<org>/mcp`, where it
gets the four messaging tools plus claim and update for its own work item. It lasts at most 8 hours, and stops working as
soon as the run ends or its work item is released. Until the agent config carries it, a cloud run cannot reach
these tools, so it cannot acknowledge what it receives.
When a run reports `DONE`, the Worker starts one reviewer run for that pull request
([#140](https://github.com/wazootech/wboard/issues/140)): another model family, the same payer, and what is left of the
writer's budget, on a model the org's `models.allow` permits. Only the writer's own open pull request counts: in the
work item's repository, from its `wboard-<number>` branch, not a fork, into the default branch. The reviewer gets the issue and the diff at that pull request's head commit in its goal, fetched
with GET requests, and no GitHub credential at all, so it cannot push, comment, or merge. The Worker records its `WBOARD: REVIEW` verdict and summary on
its run. A reviewer still live after 30 minutes is stopped and failed; if the stop fails, sync retries it each pass and fails the reviewer anyway once its session is gone or after 60 minutes. A review a
sync missed starts at a later sync, once per pull request and round; a later writer's `DONE` on a reviewed pull request starts the next round, and past the round cap the card goes to "needs you". To stop reviews, set `WBOARD_REVIEW` to `off` under `vars` in `wrangler.jsonc` and
merge it; a value set in the Cloudflare dashboard is reset by the next deploy. The Worker reads GitHub with tokens from
the wboard GitHub App (below). Without the App, it reads with the optional secret `GITHUB_REVIEW_TOKEN`, a read-only
token, or, without that, only public repositories, anonymously.
Once a verdict is in ([#158](https://github.com/wazootech/wboard/issues/158)), the Worker reads the pull request again:
its CI, whether GitHub can merge it, every changed path (both sides of a rename), each file's mode, and whether it
bumps a version. CI is green only when every check the base branch requires (its rulesets and legacy protection, by
name and, where a rule names one, by App) is present and passed, no check run, status or finished check suite failed,
and nothing is still running ([#170](https://github.com/wazootech/wboard/issues/170)). A queued suite counts when it
comes from GitHub Actions, has runs, or comes from an App a required check names; other Apps leave an empty queued
suite on every commit, which is ignored. Cancelled checks or suites, or none at all, are `checks_unavailable`: neither
green nor a failure. If the checks or the required checks cannot be read in full, CI is unknown, never green. On a
private repository whose plan has no rulesets, GitHub refuses the rulesets read, which counts as no rulesets; legacy
branch protection is still read. **An org must require its checks on the base branch before wboard can ever merge:**
with none required, wboard cannot tell the set of checks is complete, so a passed review goes to a person with the
reason `checks_unavailable`, while a request for changes still starts a fixer. Before a merge it waits up to 30
minutes for running, missing or unavailable checks and for GitHub to work out mergeability; past that, a person
decides, with the reason `checks_unavailable`, and cancelled checks never start a fixer. For any verdict it retries
GitHub rate limits, server errors and timeouts in that window. Then it asks the review gate, which decides from the
stored verdict record: a rebase that keeps the patch carries the verdict, and a changed patch needs a person. A review
whose record cannot be saved goes to a person, except that one asking for changes to the very commit it read still
starts a fixer. A merge takes only the head commit the gate checked, squashed, and the Worker then watches the merge commit's checks and suites for up to 60 minutes.
Green counts as `passed` only once the merge is 2 minutes old, so a late App's check is not missed; a failure is
`failed`, and checks that never all ran and passed are `unavailable`. A request
for changes, within the round cap, starts a fixer run on the same work item, branch, payer, and writer's model, with the
reviewer's findings, read again from its last message, as untrusted data; its `DONE`, or any later writer's, starts the next round's review.
A fixer starts only with at least $1.50 left of the reviewer's budget, else the card reads "not enough budget left for
a fix" with the amounts and a person takes over; every run is told its budget, and to push before 80% of it is spent.
A fixer that reports `BLOCKED`, ends its turn without `DONE`, or runs past 2 hours is stopped and failed. Anything
else, or any doubt, puts the card in "needs you" with the reason, until a new commit lands on the pull request.
Auto-merge, deploys, and publishes are off by default.

**The wboard GitHub App** ([#183](https://github.com/wazootech/wboard/issues/183)). With `GITHUB_APP_ID` (a var in
`wrangler.jsonc`) and the secret `GITHUB_APP_PRIVATE_KEY` set, the Worker mints a short-lived installation token for
each job, scoped to one repository and only the permissions it needs:

- the org's model allowlist: `.github`, Contents read;
- review reads, facts, and CI: the pull request's repository, Contents, Pull requests, Issues, Checks, and Commit
  statuses read. Branch rulesets need Metadata read, which every installation token has, and legacy branch protection comes from the branch answer, under Contents read;
- a fixer: the work item's repository, Contents and Pull requests write, for an hour. The Worker gives a running fixer a
  new token 15 minutes before its token expires.

Tokens are cached in the Worker until 5 minutes before they expire. A work item outside the org gets no token. A failed mint
is logged with GitHub's status, never a secret; a rate limit or server error is retried, and anything else goes to a
person. Without the App, no fixer starts, and a person fixes. To set it up:

1. On the App's settings page, add the **Checks: read** and **Commit statuses: read** repository permissions, then
   accept them on the org's installation.
1. Under **Private keys**, generate a key. GitHub downloads a `.pem` file.
1. Run `bunx wrangler secret put GITHUB_APP_PRIVATE_KEY < key.pem`, or paste the file into the Worker's secrets in the
   Cloudflare dashboard. The key can be PKCS#1 as downloaded, or PKCS#8. Then delete the file.
1. Check that `GITHUB_APP_ID` in `wrangler.jsonc` is the App's ID (`6178297` for wboard-at-wazoo).

The App is not a bypass actor on any branch rule, so it cannot merge past the review rule. Auto-merge will use
this same App ([#157](https://github.com/wazootech/wboard/issues/157)); until then, merging uses the per-org secret
`GITHUB_MERGE_TOKEN_<ORG>`, named with the org's login in upper case and `_` for any other character (`wazootech` gives
`GITHUB_MERGE_TOKEN_WAZOOTECH`). Only the Worker uses it, only for that org's work items, and no run gets it. Without
the App, it also reads the pull request's facts. It needs Contents read and write, Pull requests read and write, Checks
and Commit statuses read, and Metadata read, on the org's repositories, and it must be allowed to merge past the
default branch's rules, or GitHub blocks the merge and a person takes it. Without it, a person merges.

- **Your own key.** Open **Settings** and paste an Anthropic API key. wboard checks that it works,
  seals it with a key derived from `SESSION_SECRET`, and keeps it in the org's PresenceObject under your wboard
  profile ID (minted from your GitHub account ID, scoped to this org), so a renamed login never hands it to someone
  else. The page never gets it back; you can remove it at
  any time. Sessions from before this change sign in again first.
- **The org's key.** Set `ANTHROPIC_API_KEY` as a Worker secret, and it pays for anyone who has not connected their own.
- **Your choice.** With both, your own key pays unless you pick **the org's key** under **Pay with** in Settings. The
  choice is saved with your account, and your key stays saved for when you switch back.
- **Who pays for a cloud Start** ([#93](https://github.com/wazootech/wboard/issues/93)). The order is a choice for this
  one run, then your saved **Pay with**, then the org's default. An org that saved no policy offers both and defaults
  to the org's key. Org owners change it with `PUT /<org>/api/org-policy` (`{"offers": ["org", "personal"],
"default": "org"}`); it is stored as org bindings that point at `ANTHROPIC_API_KEY`, never a copy of it. If the
  chosen payer cannot pay, Start asks before another one does. Cloud runs run only on the org's key for now, so
  choosing your own key asks whether the org should pay instead.

The model picker lists the models the paying key can use, narrowed by `models` in `wboard.yml`:

```yaml
models:
  allow: [claude-sonnet-5-6, claude-opus-5-6] # empty or absent: every model the key can use
  default: claude-sonnet-5-6
```

The model you pick in Settings is saved with your account, sealed in the same vault as the key, so it follows you to
another browser.

#### Waivers

A run whose evidence cannot settle can be waived by a person, for one exact patch and at most 7 days. On the hosted
board, a card with failed or missing evidence has **Waive evidence**: it shows what you would sign (the repositories, the
pull request, head, patch identity, and whether you started the run), then asks for a reason and a second click. A waived
card names who waived it, why and until when, and has **Withdraw waiver**; a merge that relied on it says so. After the head moves, the card also offers **Waive evidence** again. Only a
person signed in to the board in a browser can sign, never an agent, a run's token (`wbs_...`), the MCP tools or the CLI.
`<org>/.github/wboard.yml` on its default branch says who may:

```yaml
waivers:
  minimumRole: write # write, maintain, admin, or owner (an org owner who is also an admin of the repository)
  ownRuns: true # whether a person may waive a run they started
```

A missing key takes the default shown. An invalid value or an unknown key refuses every waiver and names the key. The
role is read from GitHub with the person's own token. A custom role counts as the legacy permission it is based on,
so one based on maintain counts as `write`. Signing repeats what the preview showed, and is refused if the patch, the
seal or the unsettled repositories have changed.

A waiver can be withdrawn before it expires, by its signer or by anyone who could sign it (`ownRuns` does not apply).
It stops counting at once, and a new one may be signed. A merge already under way is not stopped.

#### Spend

Each card shows what recorded runs on its work item cost, such as "$3.10 · 2 runs", with each run's model,
token counts, minutes, and who started it on hover. The header shows the board's total. Figures are at list price,
not the billed amount.

wboard records one row per run in the org's PresenceObject (SQLite): counts and the model name, never transcript
text. Unlike a lease, a row outlives its run. Cloud runs ([#39](https://github.com/wazootech/wboard/issues/39))
are the only source so far; sessions on your own machine are not recorded yet.

Stored names did not change: the run table is still called `sessions`, run IDs start `ws_`, and spend rows keep their
`session` key.

### Agents

Add wboard as an MCP server. It gives the agent `wboard_next`, `wboard_claim`, `wboard_update` and `wboard_release`, and
tells Claude Code and Codex apart by the client name. With a hosted `server:`, it also gives `wboard_runs`,
`wboard_send`, `wboard_inbox` and `wboard_ack` for messages between sessions, and the read-only `wboard_delegation`
for a work item's delegations (a session token reads only its own). A session sends as the session it holds a
work item with, or as its person until it claims one; the sender is never an argument. Claim and update say when messages
are waiting. The hosted connector serves the same tools.

A delegation records which definition it was granted under. v1 stamps identity only; validity is not checked. Each run
carries its delegation's hash, and a writer Start whose current definition differs from the grant asks for new terms.

Message bodies are private. `GET /v1/messages/board` pages through the org's messages, newest first (`pageSize` up to
200, then `pageToken`), and `GET /v1/messages/<id>` shows one. Everyone in the org sees the metadata: sender,
recipient, kind, state, thread, times, and the last move's `reason` (at most 120 characters). The body goes only to
the people who owned the sender or the recipient when the message was sent: the person, the session's
pilot, or the work item's holders then. People are addressed by profile ID (`person:prof_…`); `person:<login>` in a send is
looked up to the profile of the account last verified under that login, and is refused (400) when no account is on
record for the login. A message shows the sender's login beside its profile ID, as a label only. When a profile first
signs in after this change, its older messages are rewritten under it by the account ID they were stamped with, never by
login; mail from before owners were stamped names no account, so it is left as it was. Owners are stamped by profile ID, so a lapsed lease or a renamed login keeps its
bodies and a later holder of the work item or login gets none. A session token sees only its own session's mail, not its
pilot's. No org role, owner or admin, reads other people's bodies.

```sh
claude mcp add wboard -- wboard mcp
```

```toml
# ~/.codex/config.toml
[mcp_servers.wboard]
command = "wboard"
args = ["mcp"]
# Codex starts MCP servers with a filtered environment. Without this, a session the host started holds its work item
# twice, once from hooks and once from MCP, and the MCP claim is refused.
env_vars = ["WBOARD_TASK", "WBOARD_SESSION", "WBOARD_HARNESS", "WBOARD_AGENT"]
# `codex exec`, which the host starts, cannot ask before a tool call, so without this it refuses wboard's tools.
default_tools_approval_mode = "approve"
```

Claims made through MCP do not assign the issue on GitHub; only `wboard claim` does.

An agent can say who pays for its work: `wboard_claim` and `wboard_update` take `payer`, either `org` or `personal`. The card
shows "Payer: personal, reported by the session", or "Payer not reported". wboard cannot check it, so it never counts
toward [spend](#spend). A run wboard started keeps the payer wboard recorded, whatever its agent says.

#### Hosted connector

With nothing installed, connect to the hosted Worker instead. It serves the same four tools, from the same code, at
`https://wboard.wazoo.dev/<org>/mcp`:

```sh
claude mcp add --transport http wboard https://wboard.wazoo.dev/wazootech/mcp
```

On first use, `/mcp` opens a browser: confirm the app, then sign in with GitHub. Claims are made as that GitHub account,
and only members of the org get in. Membership is checked again on every call (cached five minutes) and on every token
refresh, so leaving the org cuts access.

A cloud run's token is checked the same way: at most five minutes after the person who started the run leaves the org,
the connector and the message API refuse it. The Worker asks GitHub as the wboard App, which needs Members read. If
GitHub does not answer, the call fails and can be tried again. Without `GITHUB_APP_PRIVATE_KEY` the Worker cannot ask,
and the token works until the run ends or 8 hours pass.

The Worker is its own OAuth authorization server for this (dynamic client registration, PKCE S256, refresh tokens),
and it stores nothing: client IDs, codes and tokens are sealed with a key derived from `SESSION_SECRET`, like the
session cookie. An access token lasts at most an hour. GitHub sign-in returns through the App's existing
`/auth/callback`.

For heartbeats that do not depend on the model, add `wboard hook` to the harness's hooks. It sends heartbeats only when
`WBOARD_TASK` is set (the host sets it) or the session is attached, always exits 0, and gives up after 5 seconds.
Claude Code reads this from `.claude/settings.json`, and Codex reads the same shape from `~/.codex/hooks.json`:

```json
{
  "hooks": {
    "SessionStart": [{ "hooks": [{ "type": "command", "command": "wboard hook" }] }],
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "wboard hook" }] }],
    "PostToolUse": [{ "matcher": "*", "hooks": [{ "type": "command", "command": "wboard hook" }] }],
    "Stop": [{ "hooks": [{ "type": "command", "command": "wboard hook" }] }],
    "SessionEnd": [{ "hooks": [{ "type": "command", "command": "wboard hook" }] }]
  }
}
```

In Claude Code, the same hook also tells the agent about unread messages
([#106](https://github.com/wazootech/wboard/issues/106)), for sessions wboard cannot push to: local sessions, personal
routines, and prefilled cloud sessions with `wboard` and a `wboard.yml` with `server:`. After a tool call it adds a
line next to the result saying how many are waiting; before the agent stops, it keeps it going once with a reason to
call `wboard_inbox`. Each batch of unread messages is told once, so Stop never loops. It asks wboard at most every
30 seconds per session (cached in the temp folder) and only counts, so nothing is marked seen until the agent reads.
When wboard is unreachable it says nothing and the tool call goes on. It reads the inbox of `WBOARD_SESSION`, or of the
session it attached, or else the person's. Codex hooks get heartbeats only.

#### How soon a message arrives

`wboard_runs` labels each live run or presence claim with how a message reaches it, so a sender knows what to expect:

| Label  | Holder                                       | A message reaches it                                        |
| ------ | -------------------------------------------- | ----------------------------------------------------------- |
| `push` | Cloud runs on Managed Agents                 | within about a minute: the Worker pushes on its minute pass |
| `hook` | Sessions `wboard hook` holds (attached ones) | within about 30 seconds while it works, and before it stops |
| `poll` | Everything else, such as MCP-only sessions   | when the agent next calls a wboard tool                     |

A session with only the connector can check without reading: `wboard_inbox` with `count_only` counts waiting messages
and marks none seen. A host-started session with hooks installed is labeled `poll`, though its hooks check too.

Codex asks you to trust new hooks before it runs them. Its older `notify = ["wboard", "hook"]` also works, but fires only
at the end of each turn. `wboard hook` tells a Codex hook from a Claude Code one by its `turn_id` or its `rollout-`
transcript, so the board shows the right harness even outside the host.

What has been checked for Codex: codex-cli 0.162.1 on Windows, run against a local stand-in for the model API and a
local `wboard serve`. SessionStart claimed the work item as `codex`, UserPromptSubmit and PostToolUse renewed it,
`wboard_claim` over MCP was told apart as Codex by its client name, and SessionEnd released the work item.

With a real model (`codex exec -m gpt-6-luna` on a ChatGPT account; `gpt-5.5` is refused there), an MCP
`wboard_update` claimed the work item as Codex and `notify` renewed it at the end of the turn. Not yet checked: hooks with a real model (they need
trusting first), and macOS or Linux.

### Attach

To tie a session that is already running to a work item, attach it by its session id (Claude Code's `session_id`):

```sh
wboard attach wazootech/wiki#442 --session <session-id>   # claims the work item, and assigns it if nobody is assigned
wboard attach --clear --session <session-id>          # forget it
```

This claims the work item and records the session in `~/.config/wboard/sessions.json`, which stays on the machine. When
`WBOARD_TASK` is unset, `wboard hook` looks up the hook's `session_id` there, so the attached session sends heartbeats
like one the host started. The record outlives the session, so a resumed session claims the work item again. A harness
named with `--harness` or `WBOARD_HARNESS` is kept in `harnesses.json` beside it, until it ends or is detached.

### Start

Run `wboard host` on each machine that should start runs, with a `host:` section in its `wboard.yml`. Three
words look alike: `wboard host` is this daemon, `serve --host H` is the address a presence server listens on, and the
hosted board's code lives in `src/hosted/`.

```yaml
host:
  root: C:/Users/me/workspaces/acme # holds repos/<repo> checkouts; worktrees go to worktrees/<repo>/
  harnesses:
    claude-code: [wt, -d, "{cwd}", claude, "{prompt}"] # a new Windows Terminal tab
    codex: [codex, exec, --sandbox, workspace-write, "{prompt}"] # headless
```

On macOS and Linux, `root` is a normal path, and a harness either opens a terminal or runs in the background:

```yaml
host:
  root: /Users/me/workspaces/acme
  harnesses:
    # macOS: a new WezTerm window
    claude-code: [wezterm, start, --cwd, "{cwd}", --, claude, "{prompt}"]
    # Linux: a new GNOME Terminal window
    # claude-code: [gnome-terminal, "--working-directory={cwd}", --, claude, "{prompt}"]
    # macOS or Linux: a detached tmux session; see it with `tmux attach`
    # claude-code: [tmux, new-session, -d, -c, "{cwd}", claude, "{prompt}"]
    codex: [codex, exec, --sandbox, workspace-write, "{prompt}"] # headless
```

macOS Terminal.app cannot take a command as arguments, so use a terminal that can, or tmux. Only the Windows setup has
been run end to end so far.

By default `codex exec` runs read-only, so the session could not edit its worktree. `--sandbox workspace-write` lets it
write the folder it starts in, without lifting the sandbox.

Each command is an argument array, never a shell line. On Windows, an npm `.cmd` shim such as `codex` runs as
`node <script>`, so cmd.exe never parses the arguments. `{prompt}`, `{cwd}` and `{task}` are replaced. The web view then
shows a Start control on each unheld todo card. Pressing it asks your host to:

1. check the work item is in the config's org and has a checkout under `root/repos/`;
2. claim it and assign it on GitHub if nobody is assigned;
3. create the worktree and branch `wboard-<number>`, or reuse them. Checkout hooks (such as `post-checkout`, including
   the Git LFS one) do not run while it is created; LFS files are still downloaded. Any setup done in `post-checkout`,
   like installing dependencies, must be run by hand or by the agent. Later git commands in the worktree use hooks as usual;
4. launch the harness there with `WBOARD_TASK` and `WBOARD_SESSION` set, so its MCP calls and hooks renew the same
   claim.

A host takes starts only from its own GitHub login, and builds the prompt itself.

#### Review on your host

On the hosted board, a host can also run the review loop on your own Claude subscription instead of the cloud: the
writer, then a reviewer when it reports `DONE`, a fixer when the review says `ITERATE`, and the next round's reviewer.
Each role runs headless on the machine the writer ran on. Give the host a `runs:` entry for the harness:

```yaml
host:
  root: C:/Users/me/workspaces/acme
  harnesses:
    claude-code: [wt, -d, "{cwd}", claude, "{prompt}"]
  runs:
    claude-code:
      - claude
      - -p
      - --output-format
      - json
      - --model
      - "{model}"
      - --allowedTools
      - "Read,Grep,Glob,Edit,Write,Bash(git:*),Bash(gh:*),Bash(bun:*)"
```

`{model}` is also replaced here. A command without `{prompt}` gets the prompt on stdin, which `claude -p` reads. Use
that: a reviewer's prompt holds the issue and the diff, and Windows refuses a command line past 32,767 characters. The
host refuses a run whose filled command line would pass 30,000. The allowlist lets a writer or fixer read and edit the worktree and run git, `gh` and
bun, and nothing else, without `--dangerously-skip-permissions`. A command for another harness must print the run's
final message and exit. A `codex`
entry must run `codex exec`; wboard sets the model and the sandbox itself, and refuses flags it does not know. The
program before `exec` may be a wrapper of any name: you vouch for what it does.

Codex runs are not fully supported yet: none has been run through wboard from start to end. Entries that relied on full
access are refused now, and so are flags that load other settings. Your own `config.toml` is no longer read.

Codex's sandbox refuses a commit, so for a `codex` writer or fixer the host delivers the work. It puts the issue in the
prompt, and Codex only edits files and ends with `WBOARD: DELIVER`, a title and a description. The host then commits to
`wboard-<number>` as you, pushes it with your own git sign-in and, for a writer, opens the pull request with your
GitHub token. It delivers nothing from a run that failed, and refuses links, very large files and new files named like
secrets; the card says why, and the work stays in the worktree. If a push fails and a new Start then finds nothing new,
push `wboard-<number>` by hand. Codex gets the placeholders and empty git settings that a reviewer gets, so it cannot
push with your sign-in by mistake.

A Codex run is limited only as far as Codex limits it:

- Its commands can read every file you can read, and on Windows such a file could also be sent out.

- Its commands get no network on macOS and Linux. On Windows the sandbox only sets proxy variables and command stubs,
  which a program can ignore, so treat the network as open there.
- Variables named `*KEY*`, `*SECRET*` or `*TOKEN*` are filtered out of its commands' environment, and login shells are
  off, so your profile is not loaded. This is partial: secrets under other names still reach them, and a shell may read
  other startup files, such as `.zshenv`, that export them again.
- In a Codex command, `GH_TOKEN` and the other GitHub token variables hold a placeholder, so `gh` does not use your
  saved sign-in. wboard sets them, and the rest of what it adds for the run, again after Codex's filter. This stops mistakes, not
  a program that asks your system keyring itself.
- A system Codex config that narrows `inherit` or lists an `exclude` keeps that choice. Its `include_only` is replaced,
  because Codex applies it last and it would drop what wboard sets. So are its `filters`, the newer way to write both
  lists, excludes included, as Codex cannot mix the two forms.
- Without a login shell, tools whose `PATH` comes only from a shell profile, such as nvm or Homebrew, may be missing.
- A run that shows no work for 10 minutes is ended, even if Codex is still retrying its connection.
- Codex's system and managed config still load, their MCP servers too. Managed config also overrides wboard's own flags.

With a `runs:` entry, Start on that host sends it a run instead of opening the terminal. The run is billed to you, and
the board records its token counts at $0, also when an API key pays. The round cap, not the budget, ends the loop. The
host's log says who pays, but a run's payer is known only when its command prints events. The host then:

- builds each prompt itself from the run's role; the server sends only the work item, the role, the model and the budget;
- runs a writer and a fixer in `worktrees/<repo>/wboard-<number>`, and a reviewer in a new clone beside it
  (`wboard-<number>-review-<run>`), with the pull request's head checked out, reading the issue and diff with your own
  token. The clone has its own git config and hooks and no remote, borrows the checkout's git objects, and leaves LFS
  files as pointers. It is deleted after the review;
- runs the reviewer without your `gh` login and git credential helpers, and with git over SSH turned off. These stop
  mistakes, not an agent that works around them, so its goal still says to change nothing;
- discards a review that changed a tracked file, the commit, a branch, the staged files or git's settings in its clone,
  and the card says why. New files are only logged. An old `-review` worktree is left in place: remove it with
  `git worktree remove`;
- keeps a reviewer's findings in the checkout's `.git/wboard/` folder for the fixer, and sends the board the last
  line's reading, token counts, the model that ran and that an API key paid (when the output proves them), each
  finding's severity, path and line number, and a hash of the output. Transcripts and finding text never leave the
  machine.

While a run is live, from its preparation on, the host keeps the computer from sleeping when idle, with `caffeinate` on
macOS, `systemd-inhibit` on Linux and PowerShell on Windows, and says so in its log. If that fails, it logs that the
computer may sleep and runs anyway. Keep the computer plugged in during runs: on a Windows laptop with Modern Standby on
battery, such requests end 5 minutes after the sleep timeout. Closing a laptop lid still sleeps the computer. A terminal
that Start opens is not covered.

A host reviewer runs on your own machine, so its verdict is advisory: a `MERGE` from it goes to a person, never to
auto-merge. Without a `runs:` entry for the harness, Start opens the harness as before, and the host refuses review-loop runs. A run
whose host is disconnected and silent for 30 minutes fails, and the card goes to a person.

In wboard, a host is the machine's daemon; "runner" is reserved for the Open Factory Spec's sandbox environment definition, which wboard will import as an
environment.

Factory roles are experimental and off by default. With `WBOARD_FACTORY=on` and a `factory.yaml` in the work item's repository, the Start menu offers a role select (every
worker but the foreman). A role starts on a host only, runs on the role's own model, and the host delivers the
worker's instructions ahead of wboard's prompt. A cloud Start with a role is refused.

### Past sessions

Each card lists the sessions that worked on its work item, such as "2 past sessions", with a link to each. `wboard ls` shows
the count. wboard reads them from the `Claude-Session: https://claude.ai/code/session_…` trailers in the last 30
commits of the work item's linked pull requests, so nothing new is stored.

Only sessions that committed show up, and only harnesses that write the trailer. Claude Code does; Codex does not, as
far as we know.

### Live session link

`wboard hook` sets the live link only when the harness gives it one. Claude Code documents no hook field or variable
for it; in claude.ai and Remote Control sessions it sets `CLAUDE_CODE_BRIDGE_SESSION_ID` to the `session_…` id, and
the hook uses that when it is set. A local `session_id` is not a claude.ai link, so wboard never makes one from it.
Codex has no such link.

## How it works

- **Work items come from GitHub.** A `wboard.yml` lists one or more sources: search queries for issues and pull requests, and
  project boards. wboard merges them and drops duplicates.
- **Columns come from GitHub too.** A linked pull request, its checks, and its review say whether a work item is in a PR, in
  CI, in review, or done.
- **Presence is the one thing wboard stores.** A small shared server keeps one record per held work item:

  | Field    | Meaning                                                            |
  | -------- | ------------------------------------------------------------------ |
  | task     | `owner/repo#123`                                                   |
  | holder   | a GitHub login, and the agent acting for it ("codex via ethan")    |
  | harness  | `claude-code`, `codex`, `human`, or another name                   |
  | where    | the machine and session                                            |
  | activity | `claimed` or `coding`; later columns are read from GitHub          |
  | note     | one line: what is happening now                                    |
  | lease    | expires unless a heartbeat renews it, so a crashed session lets go |

  A claim is a lease: two holders can never hold one work item. Presence is short-lived. The only lasting fact wboard writes
  to GitHub is the assignee, when a work item is claimed.

- **Sessions report on themselves.** Any harness that speaks MCP uses `wboard mcp` (`claim`, `update`, `release`,
  `next`). Claude Code and Codex hooks call `wboard hook` for heartbeats that do not depend on the model. People and
  other tools use the CLI: `wboard claim owner/repo#123`.
- **Start launches a run.** `wboard host` registers a machine and the harnesses it has. Start on a card asks one
  of your own hosts to create a worktree and launch the harness with "work on owner/repo#123". The host builds the
  prompt itself and only accepts starts from its own GitHub login.

## What wboard is not

wboard and [wtop](https://github.com/wazootech/wtop) are separate tools. Neither needs the other.

|                   | wtop                        | wboard                                              |
| ----------------- | --------------------------- | --------------------------------------------------- |
| Question          | What are my sessions doing? | Who is working on which work item, and what's next? |
| Unit              | a session                   | a GitHub issue or pull request                      |
| Scope             | one machine                 | the org, across people                              |
| Needs             | nothing: offline, no login  | a GitHub token and a small shared server            |
| Reads transcripts | yes, locally                | never                                               |

## Rules

- Transcripts never leave the machine. Only presence fields are sent.
- Visibility follows GitHub. The board fetches work items with your own token, so you see only what you can read.
- Programs run with an argument array, never through a shell.

## Build order

1. Read-only board: sources, cards, columns from GitHub.
2. Presence: the shared server, `claim` / `update` / `release`, the MCP server, hooks, live cards.
3. Hosts and the Start button.
4. Suggested next work items.
