# Agentic UI Dev Tool: privacy policy

Last updated: November 14, 2026

The Agentic UI Dev Tool Chrome extension lets you click elements on a web page, write a comment about what should change, and send that note to a destination you choose. It has no server, no account, no telemetry and no analytics. Its developers receive nothing.

## What the extension reads

Only after you click the extension's icon or press its shortcut on a page (or on a site where you turned on "Show pins without a click"):

- The page address, without its query string or fragment.
- For the element you select: a CSS selector, its tag, its visible text (up to 120 characters), a few attributes (`name`, `placeholder`, `type`, `href` path, `alt`, `title`), test IDs, ARIA labels, CSS class names and a short list of computed styles.
- On development builds, the name and source file of the component that rendered it.
- A screenshot of the visible part of the tab. Every form field is painted over before the image is stored. You can remove the screenshot from any note, or turn screenshots off for a site.

Form values and passwords are never captured.

## Flow recordings

Only when you press **Flow** on the toolbar, and only until you press it again (or after 5 minutes):

- **A video of the tab.** It shows everything visible in that tab while recording, including what you type into forms. Unlike screenshots, form fields are not painted over. No audio is recorded, and nothing outside the tab.
- **Problems on the page:** error and warning messages the page logs (cut to 300 characters, with the file and line), and requests that fail or answer with an error: their method, address without the query string, and status code. Request and response contents are never read.
- Notes you add while recording, numbered as the flow's steps.

The video stays in your browser (IndexedDB) until you send it or press Discard. Once it's attached to the Jira issue or Azure DevOps work item, the copy in your browser is deleted. Posting it to Slack keeps the copy, so you can still file it to a tracker. If it couldn't be attached (for example, it's over your Jira site's size limit), it stays so you can download it, until you delete it on its page.

## Where it is stored

- Notes and screenshots: in your browser (`chrome.storage.local`), until you send or delete them.
- Flow videos: in your browser (IndexedDB), until you discard them or they're attached to a Jira issue or Azure DevOps work item.
- Settings without secrets (site labels, Jira site and project, Azure DevOps organization and project, Linear team and project, GitHub repository, GitLab URL and project, Slack channel): in `chrome.storage.sync`, which Chrome copies to other computers signed into the same Chrome profile.
- API tokens, the Linear API key, the GitHub and GitLab tokens, the Slack bot token or webhook URL, and the local bridge token: only in `chrome.storage.local` on this computer. They are never synced or included in exported settings. Chrome does not encrypt this storage on disk, so use a scoped Atlassian API token limited to Jira issues and attachments, with a short expiry, and an Azure DevOps personal access token with only the Work Items and Project and Team scopes.

## Where notes go

Only where you send them:

- **Your Jira site**, using the API token you entered. Requests go straight from your browser to Atlassian (your site, or `api.atlassian.com` for scoped tokens).
- **Your Azure DevOps organization**, using the personal access token you entered. Requests go straight from your browser to `dev.azure.com` (or your `visualstudio.com` address).
- **Linear**, using the personal API key you entered. Requests go straight from your browser to `api.linear.app`; screenshots and flow videos are uploaded to the signed storage URL Linear gives (on `storage.googleapis.com`) and served from `uploads.linear.app` to people in your workspace.
- **GitLab**, using the access token you entered. Requests go straight from your browser to the GitLab you set (gitlab.com or your own); screenshots and flow videos are uploaded to the project. Issues are visible to everyone who can see the project, so a public project makes them public.
- **GitHub**, using the fine-grained token you entered. Requests go straight from your browser to `api.github.com`. Issues are visible to everyone who can see the repository, so a public repository makes them public.
- **Your Slack workspace**, using the bot token or webhook URL you entered. Requests go straight from your browser to `slack.com` and `files.slack.com` (bot token) or `hooks.slack.com` (webhook). Everyone in the channel you chose can see what you post there.
- **Your local coding agent bridge** (for Claude Code, Codex, Cursor or another agent), a program on your own computer at `127.0.0.1`, after you pair it with a code.
- **Your clipboard.**

The extension sends nothing to any other host.

## Permissions

| Permission | Why |
| --- | --- |
| `activeTab`, `scripting` | Show the toolbar and take a screenshot on the tab where you clicked the extension. |
| `tabCapture`, `offscreen` | Record a video of that tab when you press Flow. Chrome only allows it after you click the extension on the page. |
| `storage`, `unlimitedStorage` | Keep notes with screenshots, settings and tokens in your browser. |
| `sidePanel` | List your notes across pages. |
| `contextMenus` | "Show notes" and "Settings" on the extension icon's menu. |
| `notifications` | A desktop notification when your coding agent asks a question or needs your OK on a note and its page isn't in front. It is shown locally; nothing is sent anywhere. |
| Optional host access, asked when needed | Your Jira site, `api.atlassian.com` for scoped tokens, your Azure DevOps organization, `api.linear.app`, `storage.googleapis.com` and `uploads.linear.app` for Linear, `api.github.com`, your GitLab (gitlab.com or self-managed), `slack.com`, `files.slack.com` or `hooks.slack.com` for Slack, `127.0.0.1` for the local bridge, and sites where you want pins to show without a click. |

The extension never asks for access to all sites.

## Contact

Open an issue in the project's GitHub repository.
