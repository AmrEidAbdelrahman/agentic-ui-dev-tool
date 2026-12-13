# Connecting GitLab Issues

This guide sets up the Agentic UI extension to file notes as GitLab issues, and Claude Code to fix them. It works with gitlab.com and self-managed GitLab, and takes about five minutes.

## Before you start

- **Labels and assignees need a role above Guest.** Guests can open issues, but GitLab drops their labels and assignees without an error. Without the `agentic-ui` label, an issue doesn't show as a pin for teammates. The extension warns you when that happens. Planner, Reporter or higher works.
- **Uploads are capped by your instance.** gitlab.com takes attachments up to 100 MB; a self-managed instance may set less. A screenshot that can't be uploaded is left out, and the extension says so.

## Part 1: Create an access token

1. In GitLab, open your avatar → **Edit profile** → **Access tokens**, and click **Add new token**. (A project access token works too: the project's **Settings** → **Access tokens**, with the Reporter role or higher.)
2. Name it, for example `Agentic UI extension`, and pick a short expiry (30 to 90 days).
3. Select the **api** scope. (`read_api` can't create issues.)
4. Click **Create token** and copy it (`glpat-…`).

## Part 2: In the extension

1. Open **Settings** → **GitLab**. Keep **GitLab URL** as `https://gitlab.com`, or enter your self-managed GitLab's address (for example `https://gitlab.acme.com`).
2. Paste the token and click **Connect**. Allow access to your GitLab's host when Chrome asks.
3. Choose the **Project**. Projects you're a member of are listed, most recently active first.
4. Optionally choose a **Default assignee** (the project's members), change the **Labels**, or turn on **One issue per batch**.
5. Click **Save**.
6. On the **Sites** page, open your site and tick **Send to GitLab**. A site can file into its own project: enter its path (for example `web/shop`) under the site's GitLab settings.

## Part 3: What gets filed

Each note becomes an issue:

- **Title:** `[UI]`, the component or element text, and the start of your comment.
- **Description:** your comment; the page, environment, element, component and search hints as a list; the screenshot, uploaded to the project; then the annotation JSON in a collapsed **Agent context (annotation.json)** block. Page text is kept in code formatting, so text on the page can't @mention people or link other issues.
- **Labels:** `agentic-ui` (or yours) and the site's environment. GitLab creates missing labels in the project.
- **Assignee:** the default from settings, or the one you pick in the note's popover.

A note already filed is never filed twice.

**Deleting a note** offers to **close** its issue (deleting issues needs the Owner role). It can be reopened in GitLab.

**Recorded flows** become one issue with the video uploaded and shown in the description, the steps with their screenshots, the problems logged while recording, and `flow.json`. If the video can't be uploaded, the recording stays in the browser so you can attach it by hand.

## Part 4: The team's issues

With **Show the team's issues on the page** on (the default), open issues with the `agentic-ui` label that were filed from a site show as pins on its pages, and in the side panel's **Team** tab.

- **Pick** checks the issue in GitLab and assigns you if nobody has it. GitLab issues have no In Progress state, so nothing else changes.
- Once picked, an issue shows only for its assignees and the person who filed it.
- **Release** unassigns you.
- GitLab can't assign only if nobody has the issue yet, so the extension reads it back after picking. If two people pick at the same moment, the one GitLab saved last keeps it, and the other is told.

## Part 5: Fixing issues from Claude Code

The `fix-ui-annotations` skill reads issues with the GitLab CLI. Run `glab auth login` once (add `--hostname gitlab.acme.com` for a self-managed GitLab), then ask Claude Code to "fix web/shop#12" or "fix the open agentic-ui issues". It reads the annotation JSON from the issue, makes the change, and comments on the issue.

## Troubleshooting

| Message | What to do |
| --- | --- |
| GitLab rejected the token | It expired, was revoked, or belongs to another GitLab. Check the URL, create a new token and paste it. |
| GitLab couldn't find web/shop, or the token can't see it | Check the project path, and that the token's user (or the project token) has access. |
| GitLab refused (403) | Give the token the **api** scope, and your account the Reporter role or higher. |
| GitLab didn't add the labels | Your role on the project is Guest. Ask a maintainer for Planner or Reporter. |
| Couldn't reach GitLab | Check the GitLab URL, your VPN for a self-managed instance, and allow access when Chrome asks. |
| GitLab is rate limiting the token | Wait the time shown and send again. |
