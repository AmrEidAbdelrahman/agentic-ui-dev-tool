import { SLACK_CONFIG_SCHEMA, WEBHOOK, type SlackLink } from '@agentic-ui/handler-slack';
import type { Connector } from './types.js';

/** Slack: one channel message per note, through a bot token (with screenshots) or an incoming webhook (text only). Sending is in slack.worker.ts. */
export const slackConnector: Connector = {
  name: 'slack',
  label: 'Send to Slack',
  title: 'Slack',
  twoWay: false,
  files: true,
  runs: 'worker',
  // Off until chosen, like Azure DevOps.
  kind: 'destination',
  settings: {
    schema: SLACK_CONFIG_SCHEMA,
    // The Web API and its upload host, or the webhook host.
    hosts: (v) => (v.connectWith === WEBHOOK ? ['https://hooks.slack.com/*'] : ['https://slack.com/*', 'https://files.slack.com/*']),
  },
  siteSchema: {
    type: 'object',
    properties: {
      channel: {
        type: 'string', title: 'Slack channel ID for this site',
        description: 'For example C0123ABCD (in Slack: the channel\'s details, at the bottom). Bot token only; the app must be in the channel. Leave empty to use the Slack settings.',
      },
    },
  },
  sendNow: true,
  flow: { action: 'file-flow' },
  unfile: { action: 'delete-messages', noun: 'Slack message' },

  describe(a) {
    const link = a.extensions?.slack as SlackLink | undefined;
    if (!link) return {};
    if ('webhook' in link) return { info: ['Posted to Slack by webhook (no link, can\'t be deleted from here)'] };
    return { actions: link.attachments === 'failed' || link.attachments === 'pending' ? [{ label: 'Retry Slack thread files', action: 'retry-attachments' }] : [] };
  },
};
