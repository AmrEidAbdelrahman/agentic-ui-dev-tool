# Connecting Slack

This guide sets up the Agentic UI extension to post notes to a Slack channel. It takes about five minutes.

There are two ways to connect:

| | Bot token | Incoming webhook |
| --- | --- | --- |
| Setup | Create a Slack app, copy its token, pick a channel | Create a Slack app, copy one URL |
| Each note | One message with the screenshot in it, and `annotation.json` in its thread | One text-only message |
| Delete the message when you delete the note | Yes | No |
| Recorded flows | Yes, with the video in the thread | No |
| Link from the note to the message | Yes | No |

Use the bot token unless you only need a quick text ping.

## Part 1: Create the Slack app

1. Open [api.slack.com/apps](https://api.slack.com/apps) and click **Create New App** → **From a manifest**.
2. Choose your workspace, and paste this manifest (YAML):

   ```yaml
   display_information:
     name: Agentic UI
     description: UI notes from the Agentic UI extension
   features:
     bot_user:
       display_name: Agentic UI
   oauth_config:
     scopes:
       bot:
         - chat:write
         - files:write
         - channels:read
         - groups:read
         - incoming-webhook
   ```

   Leave out `incoming-webhook` if you will only use the bot token.
3. Click **Create**, then **Install to Workspace** and **Allow**. Your workspace may need an admin to approve the app.

What each scope is for:

| Scope | Why |
| --- | --- |
| `chat:write` | Post a message for each note, and delete it with its note. |
| `files:write` | Upload the screenshot, `annotation.json` and flow videos, and delete them with their note. |
| `channels:read`, `groups:read` | List the public and private channels the app is in, for the Channel setting. |
| `incoming-webhook` | Only for the webhook connection. |

## Part 2: In the extension

### With a bot token

1. In the Slack app, open **OAuth & Permissions** and copy the **Bot User OAuth Token** (it starts with `xoxb-`).
2. In Slack, open the channel for UI notes and type `/invite @Agentic UI`. The app can only post in channels it was added to.
3. In the extension, open **Settings** → **Slack**. Leave **Connect with** on **Bot token**, paste the token, and click **Connect**. Allow access to `slack.com` when Chrome asks.
4. Choose the **Channel** and click **Save**.
5. On the **Sites** page, open your site and tick **Send to Slack**. A site can post to its own channel: enter its channel ID under the site's Slack settings (in Slack, the ID is at the bottom of the channel's details).

### With an incoming webhook

1. In the Slack app, open **Incoming Webhooks**, turn them on, click **Add New Webhook to Workspace**, and pick the channel.
2. Copy the webhook URL (it starts with `https://hooks.slack.com/services/`).
3. In the extension, open **Settings** → **Slack**, set **Connect with** to **Incoming webhook**, paste the URL, and click **Connect**. This checks the URL without posting anything. Click **Save**.
4. Tick **Send to Slack** for your site.

## Part 3: What gets posted

Each note is its own message: a header with the element and the start of your comment, the comment, the screenshot (bot token only), then the page, environment, element and component details, and the note's ID. With a bot token, the message's thread has `annotation.json`, the full note for an agent or a script. If Slack doesn't show the screenshot in the message, it goes in the thread too.

A note already posted is never posted twice. It can still go to Jira, Azure DevOps or Claude Code.

When you delete a note that has a Slack message, the extension asks whether to delete the message too. That needs the bot token the message was posted with.

**Recorded flows:** with a bot token, **Send to Slack** in the flow form posts one message with your title and description, the steps and the page's problems, and puts the video, the steps' screenshots and `flow.json` in its thread. The recording stays in your browser, so you can still file it to Jira or Azure DevOps. If you filed it to a tracker first, the tracker has the video: the Slack message links the issue instead.

## Troubleshooting

| Message | What to do |
| --- | --- |
| Slack rejected the bot token | Copy the Bot User OAuth Token again. A reinstalled app gets a new token. |
| The Slack app is missing a scope | Add the scope under **OAuth & Permissions** → **Bot Token Scopes**, reinstall the app, and copy the new token. |
| The app isn't in the channel / isn't in any channel yet | Type `/invite @Agentic UI` in the channel, then click **Load** next to Channel. |
| Slack rejected the webhook URL | The webhook was removed, or the app was uninstalled. Add a new webhook and paste its URL. |
| Recorded flows need the Bot token connection | Webhooks can't post files. Switch to a bot token. |
| Slack is rate limiting the app | Slack allows about one message a second per channel. The extension waits and retries; for a big batch, send again after a minute. |
