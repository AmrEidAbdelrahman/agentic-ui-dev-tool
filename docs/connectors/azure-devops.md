# Connecting Azure DevOps

This guide sets up the Agentic UI extension to file notes as Azure DevOps work items, and Claude Code to fix them. It takes about ten minutes.

- **Part 1, Azure DevOps:** check your access and create a personal access token.
- **Part 2, the extension:** enter the token, choose the project, and set up your sites.
- **Part 3, sending notes:** what a work item looks like.
- **Part 4, Claude Code:** fix the work items from Claude Code (developers).
- **Troubleshooting** at the end.

## Before you start

- **Azure DevOps Services only.** Your organization's address looks like `https://dev.azure.com/yourorg` (or the older `https://yourorg.visualstudio.com`). Azure DevOps Server (on-premises) is not supported yet.
- **Chrome, Edge or Brave** with the Agentic UI extension installed (see the [README](../../packages/extension/README.md#install)).
- **An account that can create work items** in the project you will file into.

---

## Part 1: In Azure DevOps

### 1.1 Check your permissions

In the project (or the area path) you will file into, your account needs:

| Permission | Why |
| --- | --- |
| View project-level information | The extension lists the projects, teams and area paths. |
| Edit work items in this node | Each note becomes a work item, and its screenshot and `annotation.json` are attached. |
| Delete and restore work items (optional) | Only to delete a work item when you delete its note. |

Contributors have the first two by default. If you can't create a work item and attach a file to it in the project, ask a project admin.

### 1.2 Create a personal access token

1. In Azure DevOps, open **User settings** (the icon next to your picture, top right) → **Personal access tokens**.
2. Click **New Token**.
3. Name it, for example `Agentic UI extension`, choose your organization, and choose an expiry. A short expiry (30 to 90 days) is safest; you'll replace it when it runs out.
4. Under **Scopes**, choose **Custom defined**, then:
   - **Work Items: Read & write**: create work items, attach files, and delete them.
   - **Project and Team: Read**: list projects, teams and the people in them. Click **Show all scopes** if you don't see it.
5. Click **Create**, then copy the token. Azure DevOps shows it only once.

> Your organization's admins may limit token lifetimes or turn personal access tokens off. If **New Token** is missing, ask them.

### 1.3 Choose where work items go

Decide on:

- **The project**, for example `Shop`.
- **The work item type**, usually **Bug** or **Task**. Which types you have depends on the project's process (Agile, Scrum, Basic, CMMI or your own).
- **The area path** (optional), for example `Shop\Web`, so items land on the right team's board.

You don't need to create tags: Azure DevOps creates them when the first work item uses them.

---

## Part 2: In the extension

### 2.1 Enter your details

Open the extension's settings (right-click the icon → **Settings**) and go to **Azure DevOps**:

1. **Organization URL:** for example `https://dev.azure.com/yourorg`.
2. **Personal access token:** paste the token from step 1.2.
3. Click **Connect**. Chrome asks to let the extension read and change data on `dev.azure.com`; click **Allow**. The row turns green and says who you're connected as.
4. Choose the **Project**, then the **Work item type**.
5. Optionally choose the **Area path** and the **Default assignee**. People come from the project's teams. Leave the assignee empty to file work items unassigned; you can still pick someone on each note.
6. Next to **Required fields**, click **Load**. If the type needs fields that have no default (a custom **Team** field, say), fill in a value for each. Type the value as Azure DevOps shows it, for example `Web` or `3`.
7. **Tags:** `agentic-ui` by default. Claude Code's skill searches for this tag, so keep it and add your own after a comma if you like. The site's environment (for example `staging`) is added as a tag too.
8. **One work item per batch:** off by default, so each note becomes its own work item.
9. Click **Save**.

Your token is stored only on this computer. It is never synced to your other computers and never included in exported settings.

### 2.2 Set up your site

Under **Sites**, add your app's address (for example `https://staging.example.com`) and, in its card:

- Set the **Environment**, for example `staging`.
- Under **Buttons on this site**, tick **Send to Azure DevOps**. It's off by default, since most teams use one tracker.
- Optionally set an **Azure DevOps project for this site** or an **Area path for this site**.

---

## Part 3: Sending notes

1. Open your site, click the extension icon, click an element and write what should change. With Azure DevOps set up, two controls appear under the comment:
   - **Assignee:** **Default** uses the default from settings; you can pick anyone in the project's teams, or **Unassigned**.
   - **Send to Azure DevOps now:** files the work item as soon as you click **Add note**.
2. Send the drafts from the toolbar or the side panel with **Send to Azure DevOps**.
3. A message confirms which work items were filed, for example "Filed 2 work items: #1234, #1235." Each note's pin shows its number; click it to open the work item.

### What each work item contains

```
Title:  [UI] FilterPanel "Apply filters": Make this button full width on mobile
Tags:   agentic-ui; staging

Repro Steps (Bugs) or Description (other types):
  Make this button full width on mobile
  Page: https://staging.example.com/orders (390x844)
  Environment: staging, build 4f2c9e1
  Element: button[data-testid="filter-apply"]
  Search for: data-testid="filter-apply", text "Apply filters"
  Agent context (annotation.json)   ← the full note as JSON

Attachments: screenshot.webp, annotation.json
```

Bugs show **Repro Steps** on their form instead of **Description**, so the extension writes there for any type that has it.

### Recording a flow

Recording works as described in the [Jira guide](jira.md#recording-a-flow). When a site has both Jira and Azure DevOps ticked, the form has a button for each, and after sending to one you can send to the other. **Send to Azure DevOps** files one work item with the video (`flow-<date>.mp4`), each step's screenshot and `flow.json` attached. The extension uploads files of up to 60 MB; a longer video stays in your browser so you can download it.

### Deleting a note and its work item

When you delete a note that has a work item, the extension asks: **Also delete #1234 in Azure DevOps?** **Delete note and #1234** moves the work item to the project's **Recycle Bin** (Boards → Work items → Recycle bin), where a project admin can restore it. **Keep issue** deletes only the note.

### Seeing and picking the team's work items

Everyone whose extension points at the same project sees the open work items filed from a site as pins on that site's pages, and in the side panel's **Team** tab. A work item is open until its state is in the **Resolved**, **Completed** or **Removed** category.

**Pick** asks Azure DevOps for the work item as it is now. If it's still open and unassigned, the extension assigns it to you, but only if nobody changed it since that check, so two people can never both get it. Then it moves it to the type's first **In Progress** state (for example **Active** or **Doing**). **Release** unassigns a work item you picked and moves it back to the type's first state (for example **New**).

Once a work item is assigned, only its assignee and the person who created it see it. A **Default assignee** in these settings, or an assignee chosen on the note, makes a new work item visible only to that person and you from the start: leave it **Unassigned** if the team should pick it.

The token's **Work Items (Read & write)** scope is all picking needs. To turn the pins off, untick **Show the team's work items on the page** in the Azure DevOps settings.

The note's location is read from the **Agent context** block in the description; if Azure DevOps changed that block, it is read from the `annotation.json` attachment instead.

---

## Part 4: Fixing the work items with Claude Code (developers)

1. **Add the skill:** in the repository, run `npx @agentic-ui/cli init --extension`, or install the Claude Code plugin.
2. **Connect Claude Code to Azure DevOps** with Microsoft's [Azure DevOps MCP server](https://github.com/microsoft/azure-devops-mcp):

   ```sh
   claude mcp add azure-devops -- npx -y @azure-devops/mcp yourorg
   ```

   It signs in with your Microsoft account in the browser the first time.
3. **Ask Claude**, for example "fix #1234" or "fix the open agentic-ui work items in Shop". Claude reads the Agent context, finds the code, makes the change on your current branch, comments on the work item, and moves it to your review state. The first time, it asks which state that is and saves it in `.agentic-ui/azure-devops.json`.

---

## Troubleshooting

| What you see | What to do |
| --- | --- |
| "Azure DevOps rejected the personal access token" | The token expired, was revoked, or belongs to another organization. Create a new one (step 1.2) and save it. |
| "Azure DevOps refused the request (403)" | Your account can't create work items in this project or area path, or the token lacks **Work Items: Read & write**. |
| The **Project** list fails, or the **Assignee** list is empty | The token needs **Project and Team: Read**. |
| "Rule Error for field …" | The type requires a field. Click **Load** next to **Required fields**, fill it in, and save. |
| "… is an unknown identity" | That person isn't in the organization. Pick someone else on the note, or change the **Default assignee**. |
| "Couldn't reach Azure DevOps" | Check the organization URL, your network or VPN, and that you clicked **Allow** when Chrome asked. Click **Connect** to ask again. |
| "Filed … couldn't get the screenshot attached" | The work item was created. In the side panel, under **Sent**, click **Retry attachments** on the note. |
| "Azure DevOps didn't let you delete #1234" | You need **Delete and restore work items**. Ask a project admin, or delete it in Azure DevOps and then the note with **Keep issue**. |

## Security notes

- Requests go straight from your browser to your organization (`dev.azure.com` or `*.visualstudio.com`). The extension has no server of its own.
- The extension signs in with your token only, never with your signed-in browser session.
- Tokens are kept in Chrome's local extension storage on this computer, which Chrome doesn't encrypt on disk. Give the token only the two scopes above and a short expiry, and revoke it under **Personal access tokens** if your computer is lost.
