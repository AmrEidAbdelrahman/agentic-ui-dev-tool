# Connecting Linear

This guide sets up the Agentic UI extension to file notes as Linear issues, and Claude Code to fix them. It takes about five minutes.

## Before you start

- **A personal API key.** Linear's OAuth apps need a registered app and a client secret, so the extension signs in with a personal API key instead. Each person creates their own.
- **Labels are created for you.** If the team has no `agentic-ui` label (or the site's environment, such as `staging`), the extension creates it in the team the first time it files. If your workspace only lets admins create labels, ask an admin to create them first.

## Part 1: Create an API key

1. In Linear, open **Settings** → **Account** → **Security & access**, and under **Personal API keys** click **New API key**.
2. Name it, for example `Agentic UI extension`.
3. Give it **Read** and **Write** access (or **Read**, **Create issues** and **Create comments** if your workspace offers finer permissions), and limit it to the teams you file into.
4. Copy the key (`lin_api_…`).

## Part 2: In the extension

1. Open **Settings** → **Linear**, paste the key, and click **Connect**. Allow access when Chrome asks: `api.linear.app` for the API, and `storage.googleapis.com` and `uploads.linear.app` for the screenshot uploads.
2. Choose the **Team**, and optionally a **Project** and a **Default assignee** (team members). You can change the **Labels**, or turn on **One issue per batch**.
3. Click **Save**.
4. On the **Sites** page, open your site and tick **Send to Linear**. A site can file into its own team: enter the team's key (for example `WEB`) under the site's Linear settings. The project from the main settings is only used when it belongs to that team.

## Part 3: What gets filed

Each note becomes an issue:

- **Title:** `[UI]`, the component or element text, and the start of your comment.
- **Description:** your comment; the page, environment, element, component and search hints as a list; the screenshot; then the annotation JSON under **Agent context (annotation.json)**. Page text is kept in code formatting.
- **Labels:** `agentic-ui` (or yours) and the site's environment.
- **Assignee and project:** the defaults from settings, or the assignee you pick in the note's popover.

If the screenshot can't be uploaded, the issue is filed without it and the extension says so. A note already filed is never filed twice.

**Deleting a note** offers to cancel its issue (move it to the team's Canceled state). It can be reopened in Linear.

**Recorded flows** become one issue: your description, a link to the uploaded video, the steps with their screenshots, the problems logged while recording, and `flow.json`. If the video can't be uploaded, the recording stays in the browser so you can attach it by hand.

## Part 4: The team's issues

With **Show the team's issues on the page** on (the default), open issues in the team with the `agentic-ui` label that were filed from a site show as pins on its pages, and in the side panel's **Team** tab.

- **Pick** checks the issue in Linear, assigns you if nobody has it, and moves it to the team's first started state (In Progress) if it hadn't started.
- Once picked, an issue shows only for its assignee and the person who filed it.
- **Release** unassigns you and moves a started issue back to the team's first unstarted state (Todo).
- Linear can't assign only if nobody has the issue yet, so the extension reads it back after picking. If two people pick at the same moment, the one Linear saved last keeps it, and the other is told.

## Part 5: Fixing issues from Claude Code

The `fix-ui-annotations` skill reads issues through Linear's MCP server. Add it once with `claude mcp add --transport http linear https://mcp.linear.app/mcp`, then ask Claude Code to "fix ENG-12" or "fix the open agentic-ui issues". It reads the annotation JSON from the description, makes the change, and comments on the issue.

## Troubleshooting

| Message | What to do |
| --- | --- |
| Linear rejected the API key | It was revoked. Create a new one and paste it. |
| Linear has no team with the key … | Check the site's team key, and that the API key can see that team. |
| Linear couldn't find or create the label … | Your workspace may only let admins create labels. Ask one to create it in the team. |
| A screenshot couldn't be uploaded | Allow access to `storage.googleapis.com` and `uploads.linear.app` when Chrome asks (click **Connect** again). |
| Linear is rate limiting the API key | Wait a minute and send again. |
