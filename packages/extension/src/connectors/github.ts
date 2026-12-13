import type { ConfigOption, TeamNote } from '@agentic-ui/core';
import { ASSIGNEE_KEY, GITHUB_CONFIG_SCHEMA, type GitHubAssignee } from '@agentic-ui/handler-github';
import type { Connector } from './types.js';

/** The assignee choice that means "use the default from settings" (no entry on the note). */
const DEFAULT_ASSIGNEE = '__default';

/** The `users` action's reply (github.worker.ts). */
export interface GitHubUsers { users: ConfigOption[]; defaultId: string }

/** GitHub Issues on github.com: an issue per note or per batch, without screenshots (the API can't attach them). Sending is in github.worker.ts. */
export const githubConnector: Connector = {
  name: 'github',
  label: 'Send to GitHub',
  title: 'GitHub',
  twoWay: false,
  files: true,
  runs: 'worker',
  // Off until chosen, like the other trackers after Jira.
  kind: 'destination',
  settings: { schema: GITHUB_CONFIG_SCHEMA, hosts: () => ['https://api.github.com/*'] },
  siteSchema: {
    type: 'object',
    properties: {
      repo: { type: 'string', title: 'GitHub repository for this site', description: 'owner/name, e.g. acme/shop. The token must be granted it. Leave empty to use the GitHub settings.' },
    },
  },
  sendNow: true,
  refile: { action: 'update-issues' },
  unfile: { action: 'close-issues', noun: 'issue', closes: true },
  teamNotes: (ctx) => ctx.call<TeamNote[]>('team'),
  team: { pick: 'pick', release: 'release' },

  noteFields(ctx) {
    return [{
      id: 'github-assignee',
      label: 'Assignee',
      kind: 'select',
      visible: () => ctx.available(),
      async options() {
        const r = await ctx.call<GitHubUsers>('users');
        return [{ value: DEFAULT_ASSIGNEE, label: r.defaultId ? `Default (${r.defaultId})` : 'Default (unassigned)' }, ...r.users, { value: '', label: 'Unassigned' }];
      },
      initial: (a) => (a?.extensions?.[ASSIGNEE_KEY] as GitHubAssignee | undefined)?.login ?? DEFAULT_ASSIGNEE,
      apply(a, value) {
        const extensions = { ...a.extensions };
        if (value === DEFAULT_ASSIGNEE) delete extensions[ASSIGNEE_KEY];
        else extensions[ASSIGNEE_KEY] = { login: String(value) } satisfies GitHubAssignee;
        return { ...a, extensions };
      },
    }];
  },

  describe(a) {
    const assignee = a.extensions?.[ASSIGNEE_KEY] as GitHubAssignee | undefined;
    return { info: assignee ? [`Assignee: ${assignee.login || 'Unassigned'}`] : [] };
  },
};
