# Connecting ClickUp

This guide sets up the Agentic UI extension to file notes as ClickUp tasks. It takes about five minutes.

## Before you start

- **A personal API token.** ClickUp's OAuth apps need a client secret kept on a server, so the extension signs in with a personal API token instead. Each person uses their own, and it acts as them.
- **Tags are created for you.** The `agentic-ui` tag (and the site's environment, such as `staging`) is added to each task, and ClickUp creates the tag in the space if it's missing.

## Part 1: Get your API token

1. In ClickUp, click your avatar, then **Preferences**.
2. Open **ClickUp API** and click **Create token** (or copy the one you already have). It starts with `pk_`.

## Part 2: In the extension

1. Open **Settings** → **ClickUp**, paste the token, and click **Connect**. Allow access to `api.clickup.com` when Chrome asks.
2. Choose the **Workspace**, the **Space** and the **List** new tasks go to, and optionally a **Default assignee** (the list's members). You can change the **Tags**, or turn on **One task per batch**.
3. Optional: choose the **Review status**, where a task waits once its fix is deployed. Left empty, it's the list's first status named like "review", "QA" or "testing".
4. Click **Save**.
5. On the **Sites** page, open your site and choose **ClickUp** under **Where notes go** (if it's the only destination you've connected, sites use it already). A site can file into its own list: enter the list's ID (the number after `/li/` in its address) under the site's ClickUp settings.

## Part 3: What gets filed

Each note becomes a task in the list:

- **Name:** `[UI]`, the component or element text, and the start of your comment.
- **Description:** your comment; the page, environment, element, component and search hints as a list; then the annotation JSON under **Agent context (annotation.json)**.
- **Attachments:** the screenshots and `annotation.json`.
- **Tags:** `agentic-ui` (or yours) and the site's environment.
- **Assignee and priority:** the default from settings or the one you pick in the note's popover, and the note's severity as ClickUp priority (Urgent, High, Normal, Low) when your team rules map it.

If an attachment can't be uploaded, the task is still filed and the extension says so. A note already filed is never filed twice. **Improve** on a sent note rewrites the task's name, description and priority.

**Deleting a note** offers to close its task (the list's closed status). It can be reopened in ClickUp.

**Recorded flows** become one task: your description, the steps, the problems logged while recording, with the video, the steps' screenshots and `flow.json` attached. If the video can't be attached, the recording stays in the browser so you can attach it by hand.

## Part 4: The team's tasks

With **Show the team's tasks on the page** on (the default), open tasks in the list with the `agentic-ui` tag that were filed from a site show as pins on its pages, and in the side panel's **Team** tab.

- **Pick** checks the task in ClickUp and assigns you if nobody has it. Once picked, a task shows only for its assignees and the person who filed it.
- **Release** unassigns you, and moves a task that was in progress back to the list's first open status.
- ClickUp tasks can have several assignees and can't be assigned only if nobody has them yet, so the extension reads the task back after picking. If someone else got it at the same moment, you're taken off and told.
- **Mark deployed** moves the task to the review status. Its reporter then chooses **Fixed** (the list's first done status) or **Not fixed** with a reason, which comments on the task, attaches a screenshot of the page now, and moves it back to in progress.
- **Change status** in the note's ⋯ menu lists the list's statuses.

Statuses are read by their ClickUp type: **open** is to do, **custom** is in progress (or review, see Part 2), and **done** and **closed** are done.

## Troubleshooting

| Message | What to do |
| --- | --- |
| ClickUp rejected the API token | It was regenerated or deleted. Create a new one under your avatar → **Preferences** → **ClickUp API** and paste it. |
| The API token can't see that workspace | Choose another workspace, or use a token from a member of it. |
| …'s list has no review status | Add a status such as "in review" to the list, or choose one under **Review status**. |
| ClickUp is rate limiting the API token | Wait a minute and send again. |
