import type { ConfigOption, TeamNote } from '@agentic-ui/core';
import { ASSIGNEE_KEY, GITLAB_CONFIG_SCHEMA, type GitLabAssignee } from '@agentic-ui/handler-gitlab';
import { hostPattern } from '../shared.js';
import type { Connector } from './types.js';

/** The assignee choice that means "use the default from settings" (no entry on the note). */
const DEFAULT_ASSIGNEE = '__default';

/** The `users` action's reply (gitlab.worker.ts). */
export interface GitLabUsers { users: ConfigOption[]; defaultId: string; defaultName: string }

/** GitLab Issues on gitlab.com or a self-managed instance: an issue per note or per batch, with screenshots uploaded. Sending is in gitlab.worker.ts. */
export const gitlabConnector: Connector = {
  name: 'gitlab',
  label: 'Send to GitLab',
  title: 'GitLab',
  twoWay: false,
  files: true,
  runs: 'worker',
  // Off until chosen, like the other trackers after Jira.
  kind: 'destination',
  settings: {
    schema: GITLAB_CONFIG_SCHEMA,
    hosts(v) {
      const url = typeof v.url === 'string' && v.url ? v.url : 'https://gitlab.com';
      try { return [hostPattern(url)]; } catch { return []; }
    },
  },
  siteSchema: {
    type: 'object',
    properties: {
      project: { type: 'string', title: 'GitLab project for this site', description: 'Its path, e.g. acme/shop. Leave empty to use the GitLab settings.' },
    },
  },
  sendNow: true,
  flow: { action: 'file-flow' },
  refile: { action: 'update-issues' },
  unfile: { action: 'close-issues', noun: 'issue', closes: true },
  teamNotes: (ctx) => ctx.call<TeamNote[]>('team'),
  team: { pick: 'pick', release: 'release' },

  noteFields(ctx) {
    let users: ConfigOption[] = [];
    return [{
      id: 'gitlab-assignee',
      label: 'Assignee',
      kind: 'select',
      visible: () => ctx.available(),
      async options() {
        const r = await ctx.call<GitLabUsers>('users');
        users = r.users;
        return [{ value: DEFAULT_ASSIGNEE, label: r.defaultId ? `Default (${r.defaultName || 'from settings'})` : 'Default (unassigned)' }, ...r.users, { value: '', label: 'Unassigned' }];
      },
      initial: (a) => (a?.extensions?.[ASSIGNEE_KEY] as GitLabAssignee | undefined)?.id ?? DEFAULT_ASSIGNEE,
      apply(a, value) {
        const extensions = { ...a.extensions };
        if (value === DEFAULT_ASSIGNEE) delete extensions[ASSIGNEE_KEY];
        else extensions[ASSIGNEE_KEY] = { id: String(value), name: users.find((u) => u.value === value)?.label ?? (value ? String(value) : 'Unassigned') } satisfies GitLabAssignee;
        return { ...a, extensions };
      },
    }];
  },

  describe(a) {
    const assignee = a.extensions?.[ASSIGNEE_KEY] as GitLabAssignee | undefined;
    return { info: assignee ? [`Assignee: ${assignee.id ? assignee.name ?? assignee.id : 'Unassigned'}`] : [] };
  },
};
