import type { ConfigOption, TeamNote } from '@agentic-ui/core';
import { ASSIGNEE_KEY, LINEAR_CONFIG_SCHEMA, UPLOAD_HOSTS, type LinearAssignee } from '@agentic-ui/handler-linear';
import type { Connector } from './types.js';

/** The assignee choice that means "use the default from settings" (no entry on the note). */
const DEFAULT_ASSIGNEE = '__default';

/** The `users` action's reply (linear.worker.ts). */
export interface LinearUsers { users: ConfigOption[]; defaultId: string; defaultName: string }

/** Linear: an issue per note or per batch in one team, with screenshots uploaded. Sending is in linear.worker.ts. */
export const linearConnector: Connector = {
  name: 'linear',
  label: 'Send to Linear',
  title: 'Linear',
  twoWay: false,
  files: true,
  runs: 'worker',
  // Off until chosen, like the other trackers after Jira.
  kind: 'destination',
  settings: { schema: LINEAR_CONFIG_SCHEMA, hosts: () => ['https://api.linear.app/*', ...UPLOAD_HOSTS] },
  siteSchema: {
    type: 'object',
    properties: {
      team: { type: 'string', title: 'Linear team for this site', description: 'The team\'s key, e.g. ENG. Leave empty to use the Linear settings. A project from the settings is only used when it belongs to this team.' },
    },
  },
  sendNow: true,
  flow: { action: 'file-flow' },
  refile: { action: 'update-issues' },
  unfile: { action: 'cancel-issues', noun: 'issue', closes: true },
  teamNotes: (ctx) => ctx.call<TeamNote[]>('team'),
  team: { pick: 'pick', release: 'release' },

  noteFields(ctx) {
    let users: ConfigOption[] = [];
    return [{
      id: 'linear-assignee',
      label: 'Assignee',
      kind: 'select',
      visible: () => ctx.available(),
      async options() {
        const r = await ctx.call<LinearUsers>('users');
        users = r.users;
        return [{ value: DEFAULT_ASSIGNEE, label: r.defaultId ? `Default (${r.defaultName || 'from settings'})` : 'Default (unassigned)' }, ...r.users, { value: '', label: 'Unassigned' }];
      },
      initial: (a) => (a?.extensions?.[ASSIGNEE_KEY] as LinearAssignee | undefined)?.id ?? DEFAULT_ASSIGNEE,
      apply(a, value) {
        const extensions = { ...a.extensions };
        if (value === DEFAULT_ASSIGNEE) delete extensions[ASSIGNEE_KEY];
        else extensions[ASSIGNEE_KEY] = { id: String(value), name: users.find((u) => u.value === value)?.label ?? (value ? String(value) : 'Unassigned') } satisfies LinearAssignee;
        return { ...a, extensions };
      },
    }];
  },

  describe(a) {
    const assignee = a.extensions?.[ASSIGNEE_KEY] as LinearAssignee | undefined;
    return { info: assignee ? [`Assignee: ${assignee.id ? assignee.name ?? assignee.id : 'Unassigned'}`] : [] };
  },
};
