# Agentic UI Dev Tool for Chrome

Annotate any site with no code change. Click an element, write what should change, and send it:

- **to Jira**, from staging: one issue per note, with a screenshot, the URL, the selector, grep anchors and the full annotation JSON, so Claude Code can fix it from the ticket alone;
- **to Azure DevOps**, the same way, as work items with the screenshot and JSON attached;
- **to Linear**, as one issue per note in a team, with the screenshot in the description;
- **to ClickUp**, as one task per note in a list, with the screenshot and JSON attached;
- **to GitHub Issues**, as one issue per note with the details and JSON (GitHub's API can't attach screenshots);
- **to GitLab Issues**, on gitlab.com or self-managed, as one issue per note with the screenshot uploaded to the project;
- **to Slack**, as one channel message per note with the screenshot, through a bot token or an incoming webhook;
- **to your coding agent**, from localhost: Claude Code, Codex, Grok Build, Gemini CLI, Cursor, GitHub Copilot or any MCP client, through the local bridge, with the React component and source file, and pins that turn resolved as the agent fixes them;
- **to the clipboard**, for any other agent.

It runs the same core, adapters and handlers as the npm toolbar (`@agentic-ui/toolbar`). If a page already runs the npm toolbar, the extension steps aside.

## Install

- **Chrome Web Store:** search for "Agentic UI Dev Tool". It also works in Edge and Brave.
- **From a release zip:** download `agentic-ui-extension-<version>.zip` from GitHub Releases, unzip it, open `chrome://extensions`, turn on Developer mode, and click "Load unpacked".

## Use

1. Open a page and click the extension icon (or press **Alt+Shift+A**). The toolbar appears in annotate mode.
2. Click an element, Shift-click several, drag an area, or Alt-drag text. Write the note.
   To comment on words, turn annotate mode off (click **Annotate**), select the text as usual, and click the **Comment** button that appears above it. The words stay highlighted, and the screenshot outlines just them.
3. Send from the toolbar, or from the side panel (click the notes button on the toolbar, or right-click the icon → **Show notes**) to send notes from several pages at once.

To change the color of pins, highlights and screenshot outlines (for example when purple clashes with your site), open the toolbar's settings (the sliders icon) and pick an **Annotation color**. It applies to every site and syncs with your other settings.

Chrome only lets an extension capture a tab after a click on its icon or its shortcut, and forgets that when the tab navigates. On a new page, click the icon (or press the shortcut) once before annotating, or notes are saved without a screenshot.

### Choose what goes in tickets and reports

**Settings → Details in tickets and reports** has a switch for each extra detail a note can carry, in four groups:

- **The tester's setup:** browser and OS, zoom and window size, language and time zone, display and accessibility settings, network, scroll position.
- **What went wrong on the page:** failed requests, errors on the page, page speed (load time and Core Web Vitals), pages visited before.
- **About the element:** where it sits, its state, accessibility (name, role, color contrast), image size, link target, font, and an HTML snippet (off by default).
- **From your app:** URL parameters and values read from the page (feature flags, the signed-in role), set per site: **Sites** → **Edit**.

Details that are off are never collected. What's on appears in Jira issues, Claude Code, Copy and every export, and under **Details** on each note in the side panel. The switches are part of team presets.

### Everyone: export to a file

No account or setup needed. When you've left your comments:

1. Click **Export** on the toolbar (this site's comments), or **Export** under a site's notes in the side panel's **Notes** tab. The export page can switch to another site, or all of them.
2. Choose which comments (all, or only those not sent yet) and a format:
   - **PDF report**: every comment with its screenshot, ready to email or print.
   - **Spreadsheet (CSV)**: one row per comment, for Excel, Numbers or Google Sheets.
   - **Web page (HTML)**: one file that opens in any browser, screenshots included.
   - **Markdown** or **JSON**: for developers, wikis, AI agents and scripts.
3. Click **Export**. The file goes to your downloads.

Spreadsheet, Markdown and JSON exports come as a `.zip` with a `screenshots/` folder when your comments have screenshots. Exporting doesn't change your comments: they stay drafts, so you can export again or send them to Jira later. The PDF's pages are drawn as images so that every language shows correctly; use the web page if you need to copy text.

### Testers: Jira

The full guide, including the Jira side, tokens, required fields and troubleshooting, is in [docs/connectors/jira.md](../../docs/connectors/jira.md). In short:

1. Open the extension's settings (right-click the icon → **Settings**).
2. If your team lead shared a preset, click **Import settings…** and choose the file.
3. Under **Jira**, enter your Jira site, your email and an [API token](https://id.atlassian.com/manage-profile/security/api-tokens). A scoped token limited to Jira issues and attachments, with a short expiry, is safest.
4. Click **Connect**, choose the project, issue type and default assignee, and click **Save**.
5. Under **Sites**, add your staging site and set its environment to `staging`.

Each note becomes an issue labeled `agentic-ui` and `staging`. Its pin then shows the issue key.

Everyone whose extension points at the same project sees the site's open issues as pins on the pages they were filed from, and in the side panel's **Team** tab, with the issue's status, assignee and a link. **Pick** checks the issue in Jira, assigns it to you and moves it to In Progress; from then on only you and its reporter see it. **Release** gives it back. Azure DevOps work items and Linear, GitHub and GitLab issues work the same way (GitHub and GitLab have no In Progress state, so Pick only assigns you). Turn the pins off with **Show the team's issues on the page** in the Jira settings.

### Testers: Azure DevOps

The full guide is in [docs/connectors/azure-devops.md](../../docs/connectors/azure-devops.md). In short: under **Azure DevOps** in Settings, enter your organization URL (`https://dev.azure.com/yourorg`) and a personal access token with **Work Items (Read & write)** and **Project and Team (Read)**, click **Connect**, choose the project and work item type, and save. Then tick **Send to Azure DevOps** in your site's card. Each note becomes a work item tagged `agentic-ui` and the site's environment; Bugs get the details in **Repro Steps**.

### Testers: GitHub

The full guide is in [docs/connectors/github.md](../../docs/connectors/github.md). In short: create a fine-grained token for your repository with **Issues: Read and write**. Under **GitHub** in Settings, paste it, click **Connect**, choose the repository, and save. Then tick **Send to GitHub** in your site's card. Each note becomes an issue labeled `agentic-ui` and the site's environment, without a screenshot. Teammates' open issues show as pins to pick, as with Jira; deleting a note closes its issue as not planned.

### Testers: Linear

The full guide is in [docs/connectors/linear.md](../../docs/connectors/linear.md). In short: create a personal API key under **Settings** → **Account** → **Security & access** in Linear. Under **Linear** in Settings, paste it, click **Connect**, choose the team (and optionally a project), and save. Then tick **Send to Linear** in your site's card. Each note becomes an issue labeled `agentic-ui` and the site's environment, with its screenshot. Teammates' open issues show as pins to pick (Pick moves them to In Progress); deleting a note cancels its issue. Recorded flows can go to Linear too.

### Testers: GitLab

The full guide is in [docs/connectors/gitlab.md](../../docs/connectors/gitlab.md). In short: create an access token with the **api** scope. Under **GitLab** in Settings, keep the URL as `https://gitlab.com` or enter your self-managed GitLab, paste the token, click **Connect**, choose the project, and save. Then tick **Send to GitLab** in your site's card. Each note becomes an issue labeled `agentic-ui` and the site's environment, with its screenshot. Teammates' open issues show as pins to pick; deleting a note closes its issue. Recorded flows can go to GitLab too.

### Testers: Slack

The full guide is in [docs/connectors/slack.md](../../docs/connectors/slack.md). In short: create a Slack app from the manifest in the guide, install it, and invite it to your channel. Under **Slack** in Settings, paste the bot token (`xoxb-…`), click **Connect**, choose the channel, and save; or set **Connect with** to **Incoming webhook** and paste a webhook URL for text-only messages. Then tick **Send to Slack** in your site's card. Each note becomes one message with its screenshot, and `annotation.json` in the thread. With a bot token, recorded flows can go to Slack too.

### Testers: record a flow

For a bug that takes several steps, press **Flow** on the toolbar. It records a video of the tab while you click through, and shows how many errors, warnings and failed requests the page has had so far. Click a count to see them.

While recording, every note you add is a numbered step, with its screenshot. Press Flow again to stop: a form asks for a title and description, and **Send to Jira** (or **Send to Azure DevOps**, or **Send to Slack**) files one issue with the video, the steps and the page's problems. On a localhost site paired with Claude Code, **Send to Claude Code** sends the same flow to Claude: one note with your text and the page's problems, its steps as numbered notes, and the video saved in the project under `.agentic-ui/flows/`. A site with several of these gets a button for each, and after sending to one you can send to the others. Details are in [docs/connectors/jira.md](../../docs/connectors/jira.md#recording-a-flow).

Chrome only lets the extension record a tab after you click its icon (or press its shortcut) on that page. Recordings stop on their own after 5 minutes.

#### Video + replay

Flows record a video by default. The arrow next to **Flow** picks **Video + replay** for the next recording, and **Flow recording** in a site's settings makes it that site's default (it travels in team presets). With replay on, the extension also records the page itself with [rrweb](https://github.com/rrweb-io/rrweb): one snapshot of the page, then each change, click and scroll. The video is recorded as before.

- The recording page gets a **Replay** tab next to the video: the page rebuilt and played back, with your steps and the page's errors and failed requests marked on its timeline. Click one to jump there.
- Issues get two more files next to the video: `flow-replay.html`, a single file with the player and the recording inside that anyone can open in a browser, and `flow.json` with the page's events added. Jira and Slack can't play the HTML file inline: download it and open it.
- Sent to a coding agent, `flow.json` is saved under `.agentic-ui/flows/` and the agent reads it with the `inspect_flow` tool: what was clicked, what changed on the page in the 2 seconds after each click, and the page's HTML at any step.

#### Replay tab: the last 3 minutes

For bugs you only notice after they happen, turn on **Keep the last 3 minutes** in a site's settings (it travels in team presets). While the toolbar is on a page of that site, the extension keeps a replay of the last 3 minutes of activity in your browser: no video, and nothing leaves the browser until you send it. When something goes wrong, open **Replay** in the side panel. It shows them on a timeline with the page loads, clicks and the page's errors and failed requests, and lists what's in the range newest first. Drag the two handles to pick the range, or use **Last 15 s**, **Last 30 s**, **Last minute** or **All**, or click a moment in the list to start just before it. The timeline updates as you keep using the page, and a range that ends at the end keeps up with it. **Preview** it, then **Make replay**: the toolbar's flow form opens on the page, and you send it like a recorded flow (`flow-replay.html` and `flow.json`, no video).

To stay light on any page, it has limits:

- Only the visible tab is kept: recording pauses while a tab is in the background, and at most 3 tabs' minutes are stored.
- It records only while you're active: your mouse, clicks, scrolling, typing and page loads. 5 seconds after your last action it stops, so what the page does while you're idle (spinners, polling, clocks) isn't kept; errors and failed requests still are. Your next action starts it again from a fresh snapshot of the page. Leaving a tab idle doesn't push out what you did before, and the timeline doesn't show the idle time.
- Each tab keeps about 3 minutes of activity and at most 10 MB, in pieces of 30 seconds of activity; the oldest go first.
- Stylesheets are stored once per tab rather than in every snapshot, and everything is compressed (in the extension's background worker, not the page), so 10 MB holds much more than it sounds.
- Clicks and typing on the extension's own toolbar aren't recorded.
- A page whose snapshot is over 4 MB isn't kept. A page that changes more than 300 times a second for 5 seconds pauses for 30 seconds.
- Mouse moves and scrolls are sampled, and the page sends what it kept every 2 seconds.

The Replay tab says when a page is paused, and why. Its **Cost, live** section at the bottom shows what keeping the tab costs as you use the page: storage for this tab and all tabs against their limits, activity kept, data per minute of activity, the last snapshot's size and how long it blocked the page, how many elements are tracked, the recorder's own work per second, and the page's memory for scale. Pages are only kept while the toolbar is on them: after you click the extension icon, or always with **Show pins without a click**.

Typed values are always masked, and anything marked `data-private` (attribute or class) or `data-agentic-ui-ignore` is left out, as is the toolbar. A replay holds the page's text, so it isn't offered on sites where **Attach screenshots** is off. Images and fonts load from the site when the replay plays, so a replay of a page behind a login, or whose images changed, can show them broken later. Canvas, video, WebGL and frames from other sites show blank: use the video for those. Pages loaded during the flow without the toolbar (on a site the extension can't open by itself) are in the video but not the replay.

### Developers: Claude Code

The extension talks to Claude Code through the **agentic-ui Claude Code plugin**. The plugin carries the local bridge, so nothing is installed in your app: no package, no `.mcp.json`, no app code. Install it once per machine:

```sh
claude plugin marketplace add https://github.com/AmrEidAbdelrahman/agentic-ui-plugin.git
claude plugin install agentic-ui@agentic-ui
```

Then, in your project:

1. Start Claude Code with the plugin as a [channel](https://code.claude.com/docs/en/channels-reference), so notes arrive on their own:

   ```sh
   claude --dangerously-load-development-channels plugin:agentic-ui@agentic-ui
   ```

2. Run `/agentic-ui:pair`. In the extension's settings, open **Coding agent** (under Destinations), enter the code it shows under your localhost site, and click **Pair**. The same box is in the site's form (**Sites** → **Edit**). You pair once per project.
3. Annotate and click **Send to Claude Code** (the button is named after the agent connected to the bridge). The note appears in the session straight away, with no prompt from you. Claude fixes it and resolves the pin. If several sessions are open on the same project, the first one to pick up a note owns it, and the others skip it.

While Claude works on a note, a ring turns around its pin. When Claude needs you, the pin gets a **?** and pulses. Open it to:

- **answer a question.** Claude asks with `ask_developer` instead of in the terminal. Pick one of its choices, or type an answer.
- **allow or deny a tool.** For example, a command or a file edit Claude wants to make for that note. You can still answer in the terminal; the first answer counts.

Both also appear in the side panel, under the note. Permission prompts only reach a pin while Claude has a note open, and only when Claude Code was started as a channel (step 1).

A flow recorded with **Video + replay** has a `Replay:` line. Claude calls `inspect_flow` with the flow's ID before looking at the video: without a step it gets the timeline (page loads, clicks and typing, what changed after each click, your steps and the page's problems); with a step number it gets the page's HTML at that moment, around the step's element or a selector.

The side panel's agent tab (named after the agent, here **Claude Code**) shows the paired project's session live: whether a session is connected and its Claude Code version, the notes you sent and what Claude did with them, its questions, and **every** permission prompt, with Allow and Deny. Type in the box at the bottom to message Claude: the message reaches the session as a channel message, and Claude answers with its `reply` tool. With more than one session connected, choose which one to write to. The tab shows only what passes through the plugin's MCP server, so Claude's text and tool output in the terminal aren't there.

Channels are a research preview, so for now this needs the development flag and a confirmation on every start. On Team and Enterprise plans, an admin must turn channels on, and can add the plugin to `allowedChannelPlugins` so plain `--channels plugin:agentic-ui@agentic-ui` works. Started with plain `claude`, the plugin still works, but notes wait until you ask Claude to "fix the pending annotations".

The bridge keeps its state in `.agentic-ui/` at the project root, a folder that git-ignores itself.

To fix Jira tickets, connect Claude Code to the [Atlassian MCP server](https://github.com/atlassian/atlassian-mcp-server) and say "fix SHOP-142" or "fix the open agentic-ui tickets in SHOP". For Azure DevOps, add Microsoft's [Azure DevOps MCP server](https://github.com/microsoft/azure-devops-mcp) and say "fix #1234". For Linear, add Linear's MCP server (`claude mcp add --transport http linear https://mcp.linear.app/mcp`) and say "fix ENG-12". For GitHub, sign in the GitHub CLI (`gh auth login`) and say "fix acme/shop#12"; for GitLab, sign in `glab` (`glab auth login`) and say "fix web/shop#12". The plugin's `fix-ui-annotations` skill covers them all.

Projects that use the in-app toolbar instead of the extension set up the bridge from npm with `npx @agentic-ui/cli init`.

### Developers: Codex, Grok Build, Gemini CLI, Cursor, Copilot and other agents

The same bridge works with other coding agents, through their MCP settings. Set the agent up once per machine (Cursor and Copilot per project, run in it):

```sh
npx -y github:AmrEidAbdelrahman/agentic-ui-plugin setup codex   # or grok, gemini, cursor, copilot
```

It keeps a copy of the bridge at `~/.agentic-ui/bin/bridge.mjs` (run setup again to update it) and adds it to `~/.codex/config.toml`, `~/.grok/config.toml`, `~/.gemini/settings.json`, or the project's `.cursor/mcp.json` / `.vscode/mcp.json`. Restart the agent, then pair: ask it to "pair the extension" (or run `node ~/.agentic-ui/bin/bridge.mjs pair` in the project) and enter the code under your localhost site.

The send button and the side panel's agent tab are named after the agent connected: **Send to Codex**, a **Codex** tab. Ask the agent to "fix my UI notes". Unlike a Claude Code channel, these agents can't be sent notes on their own: they pick them up with the `list_pending` and `watch` tools, so say "keep going" and they watch for more. Messages from the side panel reach them at the end of their next tool result. Their tool approval prompts stay in the agent, and the `fix-ui-annotations` skill for Jira, Azure DevOps, Linear, GitHub and GitLab tickets is Claude Code only for now.

Any other MCP client can run `node ~/.agentic-ui/bin/bridge.mjs mcp --agent mcp` in the project; the extension names it after the client's MCP handshake.

#### Building the plugin

The plugin has its own repository (the manifest, `/agentic-ui:pair` and the marketplace file). Its runtime files are built here from `packages/bridge` and `packages/cli`:

```sh
pnpm build:plugin                  # writes into ../claude-plugin
pnpm build:plugin ~/path/to/plugin # or another clone of the plugin repository
```

That replaces `server/bridge.mjs` (the bridge in one file) and `skills/fix-ui-annotations/SKILL.md`. Commit both in the plugin repository, bump `version` in its `.claude-plugin/plugin.json`, and push. Installed users get the update when the version changes.

To test a channel locally, install from the clone in a scratch project only: `claude plugin marketplace add --scope local <clone>` and `claude plugin install --scope local agentic-ui@agentic-ui`. A plugin loaded with `--plugin-dir` runs its MCP server, but Claude Code doesn't accept it as a channel.

### Team presets

A team lead configures the sites, the Jira site and project, and labels, then clicks **Export settings**. The file has no tokens. Others import it and add only their own token.

## Develop

```sh
pnpm --filter @agentic-ui/extension build        # dist/: load it unpacked
pnpm --filter @agentic-ui/extension zip          # dist/ plus agentic-ui-extension-<version>.zip for GitHub Releases
pnpm --filter @agentic-ui/extension e2e          # builds dist-test/ and runs Playwright with the extension loaded
```

The test build differs from the release build in two ways: it is granted `<all_urls>`, because Playwright can't click the toolbar icon, and it mounts the toolbar in an open shadow root so tests can reach it. Releases use a closed shadow root.

### How it is put together

| Context | File | Does |
| --- | --- | --- |
| Content script (isolated world) | `src/content.ts` | Mounts the core toolbar in a closed shadow root, captures selections, runs page connectors (the clipboard), relays the others, adds connectors' note fields |
| Main world | `src/main.ts` | Runs the React and attributes adapters; answers the toolbar over window messages with a per-injection nonce |
| Service worker | `src/background.ts` | Injects scripts, captures and masks screenshots, runs worker connectors and their actions |
| Side panel | `src/sidepanel.ts` | Notes across pages and sites; batch sending |
| Export page | `src/export.ts`, `src/export/` | Builds PDF, CSV, HTML, Markdown and JSON exports, zipped with screenshots where needed |
| Options page | `src/options.ts` | Settings generated from each connector's config schema, sites and their overrides, team presets |
| Connectors | `src/connectors/` | One per destination: Jira, Azure DevOps, Linear, GitHub, GitLab, ClickUp, Slack, the coding agent, clipboard (see below) |

### Adding a connector

A connector puts a destination (Jira, Claude Code, Linear, Slack…) in the extension. Nothing outside `src/connectors/` names a connector. The contract is in [`src/connectors/types.ts`](src/connectors/types.ts); [`jira.ts`](src/connectors/jira.ts) is the fullest example.

1. **Handler package.** Write `packages/handler-<name>`: a core `Handler` with `send`, and for settings a `configSchema`, plus `configOptions` (lists) and `checkConfig` (the **Connect** button). Set `files: true` if it files each note once (an issue, a message). Add its source path to `SOURCES` in `build.mjs`.
2. **Page part,** `src/connectors/<name>.ts`: a `Connector` with labels, `defaultOn`, `settings` (the schema, and `hosts` for Chrome's access prompt), and optionally `siteSchema` (per-site overrides), `noteFields`, `sendNow`, `describe` (side panel details and buttons) and `siteBlock`. Every page loads this file, so it must import only types and constants from the handler package, never the code that sends.
3. **Worker part,** `src/connectors/<name>.worker.ts`: a `ConnectorWorker` with `create` (the handler), optionally `available` and `actions`. Page parts call actions with `ctx.call(action, args)`.
4. **Register** the two parts in `src/connectors/index.ts` and `src/connectors/worker.ts`.

A connector that must run in the page (it needs the DOM, like the clipboard) sets `runs: 'page'` and `create` on the page part instead, and has no worker part.

Notes are tracked per destination: a note filed in one tracker can still be sent to another, and never twice to the same one.

Privacy policy: see [`PRIVACY.md`](PRIVACY.md).
