# Connecting Jira

This guide sets up the Agentic UI extension to file notes as Jira issues, and Claude Code to fix them. It takes about ten minutes.

- **Part 1, Jira:** check your access and create an API token.
- **Part 2, the extension:** enter the token, choose the project, and set up your sites.
- **Part 3, sending notes:** what an issue looks like.
- **Part 4, Claude Code:** fix the issues from Claude Code (developers).
- **Team setup** and **Troubleshooting** at the end.

## Before you start

- **Jira Cloud only.** Your site address looks like `https://yourcompany.atlassian.net`. Jira Data Center and Server are not supported yet.
- **Chrome, Edge or Brave** with the Agentic UI extension installed (see the [README](../../packages/extension/README.md#install)).
- **A Jira account that can create issues** in the project you will file into.

---

## Part 1: In Jira

### 1.1 Check your permissions

In the project you will file into, your account needs these permissions:

| Permission | Why |
| --- | --- |
| Browse projects | The extension lists the projects you can file into. |
| Create issues | Each note becomes an issue. |
| Create attachments | The screenshot and `annotation.json` are attached to the issue. |
| Delete issues (optional) | Only to delete an issue when you delete its note. |

To check, open the project in Jira and try to create an issue and attach a file to it. If you can't, ask your Jira admin to add you to a role that has these permissions (**Project settings → People**, or the project's permission scheme).

Attachments must also be turned on for the site. A Jira admin can check this under **Settings (⚙) → System → Attachments**.

### 1.2 Note your site address

Open Jira and copy the start of the address bar, up to `.atlassian.net`. For example:

```
https://yourcompany.atlassian.net
```

### 1.3 Create an API token

The extension signs in to Jira with your email and an API token. Atlassian offers two kinds; use a **scoped token** if you can, because it can only do what the extension needs.

**Option A: scoped token (recommended)**

1. Go to [id.atlassian.com/manage-profile/security/api-tokens](https://id.atlassian.com/manage-profile/security/api-tokens) and sign in.
2. Click **Create API token with scopes**.
3. Name it, for example `Agentic UI extension`, and choose an expiry date. A short expiry (30 to 90 days) is safest; you'll replace it when it runs out.
4. Choose the app **Jira**.
5. Choose these scopes:
   - `read:jira-work`: list projects, issue types and fields.
   - `write:jira-work`: create issues and add attachments.
   - `read:jira-user`: list the people you can assign issues to.
6. Click **Create**, then **Copy**. Keep the token somewhere safe until Part 2: Atlassian shows it only once.

**Option B: classic token**

1. Go to [id.atlassian.com/manage-profile/security/api-tokens](https://id.atlassian.com/manage-profile/security/api-tokens).
2. Click **Create API token**, name it, choose an expiry date, and click **Create**.
3. Click **Copy**.

A classic token can do anything your account can do in Jira, so prefer a scoped token when your organization allows it.

> New Atlassian tokens expire after 1 to 365 days (one year by default). When yours expires, sending fails with "Jira rejected the API token". Create a new token and paste it in the extension's settings (step 2.2).

### 1.4 Choose where issues go

Decide on:

- **The project**, for example `SHOP`.
- **The issue type**, usually **Bug** or **Task**.

You don't need to create labels: Jira creates them when the first issue uses them.

---

## Part 2: In the extension

### 2.1 Open the settings

Use either:

- Right-click the extension icon in Chrome's toolbar → **Settings**.
- Or, on a page with the toolbar open: click the sliders icon on the toolbar → **Extension settings**.

### 2.2 Enter your Jira details

In the **Jira** section:

1. **Jira site:** your site address from step 1.2, for example `https://yourcompany.atlassian.net`.
2. **Email:** the email of the Atlassian account that created the token.
3. **API token:** paste the token from step 1.3.
4. **Token type:** `scoped` if you made a scoped token, otherwise `classic`.

### 2.3 Connect and choose the project

1. In the **Connection** row, click **Connect**.
2. Chrome asks to let the extension read and change data on your Jira site. Click **Allow**. With a scoped token, it also asks for `api.atlassian.com`; allow that too. The extension only ever contacts the hosts you allow here.
3. The row turns green and says who you're connected as, for example "Connected as Jane Doe". With a scoped token, the **Cloud ID** (shown only for scoped tokens) fills in by itself.
4. Choose your **Project**. Its issue types and people load by themselves.
5. Choose the **Issue type**.
6. Choose the **Default assignee**: who new issues are assigned to. Leave it on **Project default** to let Jira's own rule decide. You can change the assignee on each note (see Part 3).

Each list has a **Load** (or **Reload**) button to fetch it again, for example after someone joins the project.

If the project list is empty, your account can't create issues anywhere on the site (see Troubleshooting).

### 2.4 Fill in required fields (only if asked)

Some Jira projects require extra fields, such as **Team** or **Component**, that have no default. Next to **Required fields**, click **Load**:

- If it says "This issue type needs nothing more", go to the next step.
- Otherwise, fill in a value for each field shown:

| Field type | What to type | Example |
| --- | --- | --- |
| Select list | The option's name | `Web` |
| Multi-select, components, versions | Names, comma separated | `Web, Checkout` |
| Number | A number | `3` |
| Priority | The priority's name | `High` |
| User | The person's Atlassian account ID | `5b10ac8d82e05b22cc7d4ef5` |
| Anything else | Jira's JSON for the field | `{"id": "10020"}` |

### 2.5 Labels and batching

- **Labels:** `agentic-ui` by default. Claude Code's skill searches for this label, so keep it and add your own after a comma if you like (`agentic-ui, ui-polish`). The site's environment label (for example `staging`) is added to each issue as well.
- **One issue per batch:** off by default, so each note becomes its own issue. Turn it on to file a whole batch as one issue, which suits small polish passes.

Click **Save**. "Saved." appears under the button.

Your token is stored only on this computer. It is never synced to your other computers and never included in exported settings.

### 2.6 Set up your site

In the **Sites** section at the top:

1. Type your app's address, for example `https://staging.example.com`, and click **Add site**.
2. In the new site card:
   - **Environment:** `staging` (or `dev` / `prod`). It shows as a badge on the toolbar and becomes a Jira label.
   - **Buttons on this site:** make sure **Send to Jira** is ticked. Sites other than localhost have it on by default.
   - **Jira project for this site** (optional): a different project key for this site only.
   - **Build version** (optional): where the page exposes its commit, so tickets say which build you tested. Choose one:
     - `<meta> tag` with the tag's name, for example `app-version` for `<meta name="app-version" content="4f2c9e1">`;
     - `Global variable` with its path, for example `__APP__.commit`;
     - `URL` with a same-site path such as `/version.json`, and the JSON field, for example `commit`.
   - **Attach screenshots:** on by default. Turn it off for pages that show real customer data.
   - **Show pins without a click** (optional): pins from earlier notes appear when you open the site, without clicking the icon. Chrome asks for access to the site.

Settings save as you change them.

---

## Part 3: Sending notes to Jira

1. Open your site and click the extension icon (or press **Alt+Shift+A**). The toolbar appears with your environment badge.
2. Click an element and write what should change. When Jira is connected, two more controls appear under the comment:
   - **Assignee:** who this issue goes to. **Default** uses the default assignee from settings; you can pick anyone who can be assigned issues in the project, or **Unassigned**.
   - **Send to Jira now:** files the issue as soon as you click **Add note**, instead of waiting for you to send the drafts. The extension remembers this choice for your next notes. It shows only on new notes, so editing a draft never files it.

   Click **Add note**. Repeat on as many pages as you like. Click the icon once on each new page so screenshots can be captured.
3. Send, either:
   - from the toolbar: **Send to Jira** sends this site's drafts;
   - or from the side panel (click the notes button on the toolbar, or right-click the icon → **Show notes**): review every draft across pages, edit or delete them, then click **Send to Jira**.
4. A message confirms which issues were filed, for example "Filed 2 Jira issues: SHOP-142, SHOP-143." Each note's pin now shows its issue key; click the key to open the issue.

### What each issue contains

```
Summary:  [UI] FilterPanel "Apply filters": Make this button full width on mobile
Labels:   agentic-ui, staging

Make this button full width on mobile

Page: https://staging.example.com/orders (390x844)
Environment: staging, build 4f2c9e1
Element: button[data-testid="filter-apply"]
Search for: data-testid="filter-apply", text "Apply filters"
Component: not available on this build

▸ Agent context (annotation.json)        ← collapsed; the full note as JSON

Attachments: screenshot.webp, annotation.json
```

The screenshot dims the page around the element, outlines it, and shows your comment next to it. Form fields are painted over.

### If something fails

Notes that weren't filed stay in the drafts, so nothing is lost: fix the problem and send again. Notes that already have an issue are never filed twice. If the extension needs a settings change (an expired token, a missing required field), it opens the settings at the Jira section. See Troubleshooting below.

---

### Deleting a note and its issue

When you delete a note that has a Jira issue, from its pin or the side panel, the extension asks: **Also delete SHOP-142 in Jira?**

- **Delete note and SHOP-142** deletes the issue in Jira for everyone, then the note. It can't be undone.
- **Keep issue** deletes only the note. The issue stays in Jira.

Deleting an issue needs the **Delete issues** permission in the project, which many teams give only to admins. If Jira refuses, the note is kept and the message says why: ask a Jira admin, or delete the issue in Jira. Some notes never delete their issue: a flow's steps, which share the flow's issue, and notes filed together with others in one issue (**One issue per batch**) while those others are still there. **Clear done** in the toolbar only clears notes from the list, and leaves their issues alone.

### Recording a flow

For a bug that takes several steps, record it instead of describing it:

1. Click the extension icon on the page (Chrome only allows recording after that click), then press **Flow** on the toolbar. It turns red and shows the time.
2. Click through the bug. Next to the time, three counters show the page's **errors**, **warnings** and **failed requests** since you started. Click one to see them.
3. To point at something, add a note as usual: while recording, notes are numbered steps (①②③) with their screenshots.
4. Press Flow again to stop. Give it a title and, if you like, a description, and click **Send to Jira**.

One issue is filed with:
- **Description:** your text, the numbered steps with when each happened, the problems while recording (the first 40, with times), and the page, length and environment.
- **Attachments:** the video (`flow-<date>.mp4`), each step's screenshot (`step-1.webp`…) and `flow.json` with every step and problem for Claude Code.

You can also **Watch** the recording before sending, or **Discard** it (its notes stay, as ordinary notes). If you reload the page before deciding, the form comes back when you open the toolbar.

**Claude Code too:** when the site is also paired with Claude Code, the form has a **Send to Claude Code** button next to **Send to Jira**. Claude gets one note with your title, description and the page's problems, the steps as numbered notes, and the video saved in the project as `.agentic-ui/flows/flow-<id>.mp4`, which Claude can pull frames from. Their pins then show Claude's progress as usual. After sending to one, the form offers the other, with the same title and description. Send to Claude Code first if you want the video in both places: once Jira has it, the browser's copy is gone. Saving the video needs version 0.3.3 or later of the agentic-ui Claude Code plugin; with an older one, the flow goes without it.

Once the video is attached, the extension deletes its own copy. If the video is over your Jira site's attachment limit, the issue is still filed with the steps and problems, and the video stays in your browser so you can download it. Recordings stop on their own after 5 minutes.

---

### Seeing and picking the team's issues

Everyone whose extension points at the same Jira project sees the open issues filed from a site as pins on that site's pages, on the elements they're about. A teammate's pin shows the issue number (for example **142**) with an outline; your own notes keep their numbered pins. The side panel's **Team** tab lists the same issues for every site you've set up. **Show on /path** takes you to the note: to the tab already on that page, or it loads the page (in the current tab if it's the same site). The extension turns itself on there and opens the note's card. The first time, Chrome asks to let the extension access the site; without that, the page opens and you click the extension icon to see the note.

Click a team pin to see what was written, the issue's Jira status, who it's assigned to and who reported it, with **Open SHOP-142** to go to the issue.

**Pick** takes an issue that nobody has yet:

1. The extension asks Jira for the issue as it is now. If it's done, or someone already has it, nothing changes and you're told who has it.
2. It assigns the issue to you. If someone else picked it at the same moment, the one who was assigned first keeps it, and the other is told.
3. It moves the issue to the first **In Progress** status its workflow offers. If the workflow has none, or the move needs fields, you still have the issue and the message says so.

Once an issue is assigned, only its assignee and its reporter see it: it disappears for everyone else. Your picked issues have filled pins. **Release** (on the pin or in the Team tab) unassigns an issue you picked and moves it back to **To Do**, so anyone can pick it again. Reassigning to someone else is done in Jira.

> **Default assignees hide notes.** An issue that is assigned when it's filed (a **Default assignee** in these settings, a project default assignee in Jira, or an assignee chosen on the note) is only visible to that person and the reporter from the start. Leave new issues **Unassigned** if the team should pick them.

Picking needs the **Assign issues** and **Transition issues** permissions in the project, which developers usually have. With a scoped token, the scopes in step 1.3 are enough. Everyone must use their own token: with a shared token, everyone is the same Jira user.

- Only open issues show. When an issue moves to a Done status, its pin goes away.
- Issues appear on the page they were filed from, when the element can still be found.
- The pins refresh when you come back to the tab and every two minutes.
- You only see issues your own Jira account can see.
- To turn them off, untick **Show the team's issues on the page** in the Jira settings.

Issues filed with version 0.8 or later carry the note's location as hidden issue data, which Jira doesn't show. Older issues are found from the **Agent context** in their description.

## Part 4: Fixing the issues with Claude Code (developers)

Claude Code reads the issues through Atlassian's own MCP server, and the `fix-ui-annotations` skill tells it how to use them.

1. **Add the skill to your project.** In the repository, run:

   ```sh
   npx @agentic-ui/cli init --extension
   ```

   It writes `.claude/skills/fix-ui-annotations/SKILL.md` (and sets up the local bridge, which the Jira flow doesn't need).

2. **Connect Claude Code to Atlassian.** In the same repository, run:

   ```sh
   claude mcp add --transport http atlassian https://mcp.atlassian.com/v1/mcp/authv2
   ```

   Then start Claude Code, run `/mcp`, choose **atlassian**, and sign in to your Atlassian account in the browser. See [Atlassian's MCP server docs](https://github.com/atlassian/atlassian-mcp-server) for other sign-in options.

3. **Ask Claude to fix them**, for example:
   - "fix SHOP-142"
   - "fix the open agentic-ui tickets in SHOP"

   For each issue, Claude reads the annotation JSON from the Agent context and finds the code. It uses the component's source file when the note came from a localhost build; otherwise it searches for the test ID, ARIA label, visible text and class names. If the build commit is set and the file changed since then, it tells you before editing. When it's done, it comments on the issue with what it changed and moves the issue to your review status. The first time, it asks which status that is and saves the answer in `.agentic-ui/jira.json`. It leaves the changes on your current branch and doesn't open a pull request unless you ask.

---

## Team setup

A team lead can configure everything except the tokens once and share it:

1. The lead sets up the **Jira** section and the **Sites** as above.
2. Under **Team presets**, they click **Export settings**. This downloads `agentic-ui-preset.json`, which contains the Jira site, project, issue type, labels and site settings, but no tokens.
3. They share the file with the team.
4. Each tester installs the extension, opens **Settings → Team presets → Import settings…**, and chooses the file.
5. Each tester then does only steps 1.3 and 2.2 to 2.3: they create their own token, paste it with their email, click **Connect** (allowing Chrome's request), and click **Save**.

---

## Troubleshooting

| What you see | What to do |
| --- | --- |
| **Send to Jira** is greyed out | The Jira settings are incomplete. Open Settings and check that the site, email, token, project and issue type are all filled in and saved. |
| "Jira rejected the API token. It may have expired" | Create a new token (step 1.3), paste it in Settings, and click **Save**. Also check the email matches the account that owns the token. |
| "Jira didn't let you delete SHOP-142" | Your account lacks the **Delete issues** permission in the project. Ask a Jira admin, or delete the issue in Jira and then the note with **Keep issue**. |
| "Jira refused the request (403)" | Your account lacks a permission from step 1.1 in this project, or a scoped token lacks `write:jira-work`. |
| No **Assignee** or **Send to Jira now** under the comment | Jira isn't fully set up: in Settings, connect, choose the project and issue type, and save. Also check **Send to Jira** is ticked for the site. |
| "Jira returned 400: assignee: …" | That person can't be assigned issues in this project. Choose someone else on the note, or change the **Default assignee**. |
| The **Assignee** list is empty or says "Couldn't load choices" | A scoped token needs the `read:jira-user` scope to list people. Create a token with it (step 1.3). |
| No team pins on a page where issues were filed | Check that **Show the team's issues on the page** is ticked, that your settings point at the same project, and that the issues are still open and carry the `agentic-ui` label. Pins only show on the page the issue was filed from. An issue assigned to someone else is only shown to them and its reporter. |
| "Couldn't pick SHOP-142: Jira refused (403)" | You need the **Assign issues** permission in the project. Ask a Jira admin. |
| "Jira returned 400: customfield_…: … is required" | The project requires a field. Open Settings, click **Load** next to **Required fields**, fill in a value, and save. |
| The project list is empty | Your account can't create issues in any project. Ask your Jira admin for access. |
| "Scoped tokens need the cloud ID" | Click **Connect**, then save. |
| "Couldn't reach Jira" or "Failed to fetch" | Check the site address (it must start with `https://`), your network or VPN, and that you clicked **Allow** when Chrome asked for access. To grant it again, click **Connect**. |
| "Filed … couldn't get the screenshot attached" | The issue was created, but the upload failed. Open the side panel; under **Sent**, click **Retry attachments** on that note. |
| "Created 1 of 3 issues, then: …" | The first issue was filed; the others stay in your drafts. Fix the cause shown and send again. Only the remaining notes are filed. |
| Notes are saved "without a screenshot" | Chrome only allows a capture after you click the extension icon (or press its shortcut) on that page. Click it once, then add the note again. |
| Screenshots fail after updating or reloading the extension | Refresh the page, then click the icon again. |

## Security notes

- Requests go straight from your browser to your Jira site (or to `api.atlassian.com` for scoped tokens). The extension has no server of its own.
- The extension signs in with your token only, never with your logged-in Jira browser session.
- Tokens are kept in Chrome's local extension storage on this computer, which Chrome doesn't encrypt on disk. Use a scoped token with a short expiry, and revoke it at [id.atlassian.com](https://id.atlassian.com/manage-profile/security/api-tokens) if your computer is lost.
- See [PRIVACY.md](../../packages/extension/PRIVACY.md) for everything the extension captures and where it goes.
