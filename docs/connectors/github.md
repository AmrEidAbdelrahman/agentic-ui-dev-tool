# Connecting GitHub Issues

This guide sets up the Agentic UI extension to file notes as GitHub issues, and Claude Code to fix them. It takes about five minutes.

## Before you start

- **github.com only.** GitHub Enterprise Server isn't supported yet.
- **No screenshots.** GitHub's API can't attach files to issues, so an issue has the comment, the page, element and component details, and the full annotation JSON, but no image. Send the note to Jira, Azure DevOps or Slack too if you need the screenshot.
- **Labels and assignees need triage or write access.** Anyone who can read a repository can open issues in it, but GitHub silently drops labels and assignees for people without triage or write access. Without the `agentic-ui` label, an issue doesn't show as a pin for teammates. The extension warns you when that happens.

## Part 1: Create a fine-grained token

1. On GitHub, open **Settings** → **Developer settings** → **Personal access tokens** → **Fine-grained tokens**, and click **Generate new token**.
2. Name it, for example `Agentic UI extension`, and pick a short expiry (30 to 90 days).
3. **Resource owner:** the user or organization that owns the repository. An organization may need to approve the token.
4. **Repository access:** **Only select repositories**, and choose the repository you'll file into.
5. **Permissions** → **Repository permissions** → **Issues: Read and write**. (Metadata: Read is added automatically.)
6. Click **Generate token** and copy it.

## Part 2: In the extension

1. Open **Settings** → **GitHub**, paste the token, and click **Connect**. Allow access to `api.github.com` when Chrome asks.
2. Choose the **Repository**. Only repositories the token was granted are listed.
3. Optionally choose a **Default assignee** (people with write access to the repository), change the **Labels**, or turn on **One issue per batch**.
4. Click **Save**.
5. On the **Sites** page, open your site and tick **Send to GitHub**. A site can file into its own repository: enter `owner/name` under the site's GitHub settings.

## Part 3: What gets filed

Each note becomes an issue:

- **Title:** `[UI]`, the component or element text, and the start of your comment.
- **Body:** your comment; the page, environment, element, component and search hints as a list; then the annotation JSON in a collapsed **Agent context (annotation.json)** block. Page text is kept in code formatting, so text on the page can't @mention people or link other issues.
- **Labels:** `agentic-ui` (or yours) and the site's environment.
- **Assignee:** the default from settings, or the one you pick in the note's popover.

A note already filed is never filed twice. It can still go to Jira, Azure DevOps, Slack or Claude Code.

**Deleting a note:** GitHub's API can't delete issues, so the extension offers to **close** the issue as *not planned* instead. It can be reopened on GitHub.

**Recorded flows** can't go to GitHub: they need the video attached. Send them to Jira, Azure DevOps, Slack or Claude Code.

## Part 4: The team's issues

With **Show the team's issues on the page** on (the default), open issues with the `agentic-ui` label that were filed from a site show as pins on its pages, and in the side panel's **Team** tab.

- **Pick** checks the issue on GitHub, and assigns you if nobody has it. GitHub issues have no In Progress state, so nothing else changes. If two people pick at the same moment, the issue's history decides who was first, and the other is unassigned again.
- Once picked, an issue shows only for its assignees and the person who filed it.
- **Release** unassigns you.

## Part 5: Fixing issues from Claude Code

The `fix-ui-annotations` skill (installed by `agentic-ui init`) reads issues with the GitHub CLI. Run `gh auth login` once, then ask Claude Code to "fix acme/shop#12" or "fix the open agentic-ui issues". It reads the annotation JSON from the issue, makes the change, and comments on the issue.

## Troubleshooting

| Message | What to do |
| --- | --- |
| GitHub rejected the token | It expired or was revoked. Create a new one and paste it. |
| GitHub couldn't find owner/name, or the token wasn't granted it | Check the repository name, and that the token's repository access includes it. |
| GitHub refused (403) | Give the token **Issues: Read and write** on the repository. An organization may also need to approve the token. |
| GitHub didn't add the labels | Your account needs triage or write access to the repository. Ask a maintainer. |
| GitHub didn't assign the issue | Only people with write access can be assigned. |
| GitHub is rate limiting the token | Wait the time shown and send again. |
