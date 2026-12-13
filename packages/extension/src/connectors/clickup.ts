import type { ConfigOption, TeamNote } from '@agentic-ui/core';
import { ASSIGNEE_KEY, CLICKUP_CONFIG_SCHEMA, type ClickUpAssignee } from '@agentic-ui/handler-clickup';
import type { Connector } from './types.js';

/** The assignee choice that means "use the default from settings" (no entry on the note). */
const DEFAULT_ASSIGNEE = '__default';

/** The `users` action's reply (clickup.worker.ts). */
export interface ClickUpUsers { users: ConfigOption[]; defaultId: string; defaultName: string }

/** ClickUp: a task per note or per batch in one list, with screenshots attached. Sending is in clickup.worker.ts. */
export const clickupConnector: Connector = {
  name: 'clickup',
  label: 'Send to ClickUp',
  title: 'ClickUp',
  twoWay: false,
  files: true,
  runs: 'worker',
  kind: 'destination',
  // Attachments go to the same API host.
  settings: { schema: CLICKUP_CONFIG_SCHEMA, hosts: () => ['https://api.clickup.com/*'] },
  siteSchema: {
    type: 'object',
    properties: {
      list: { type: 'string', title: 'ClickUp list for this site', description: 'The list\'s ID: the number after /li/ in its address. Leave empty to use the ClickUp settings.' },
    },
  },
  sendNow: true,
  flow: { action: 'file-flow' },
  refile: { action: 'update-tasks' },
  unfile: { action: 'close-tasks', noun: 'task', closes: true },
  teamNotes: (ctx) => ctx.call<TeamNote[]>('team'),
  team: { pick: 'pick', release: 'release', start: 'start', review: 'review', resolve: 'resolve', reopen: 'reopen', statuses: 'statuses', status: 'set-status' },

  noteFields(ctx) {
    let users: ConfigOption[] = [];
    return [{
      id: 'clickup-assignee',
      label: 'Assignee',
      kind: 'select',
      visible: () => ctx.available(),
      async options() {
        const r = await ctx.call<ClickUpUsers>('users');
        users = r.users;
        return [{ value: DEFAULT_ASSIGNEE, label: r.defaultId ? `Default (${r.defaultName || 'from settings'})` : 'Default (unassigned)' }, ...r.users, { value: '', label: 'Unassigned' }];
      },
      initial: (a) => (a?.extensions?.[ASSIGNEE_KEY] as ClickUpAssignee | undefined)?.id ?? DEFAULT_ASSIGNEE,
      apply(a, value) {
        const extensions = { ...a.extensions };
        if (value === DEFAULT_ASSIGNEE) delete extensions[ASSIGNEE_KEY];
        else extensions[ASSIGNEE_KEY] = { id: String(value), name: users.find((u) => u.value === value)?.label ?? (value ? String(value) : 'Unassigned') } satisfies ClickUpAssignee;
        return { ...a, extensions };
      },
    }];
  },

  describe(a) {
    const assignee = a.extensions?.[ASSIGNEE_KEY] as ClickUpAssignee | undefined;
    return { info: assignee ? [`Assignee: ${assignee.id ? assignee.name ?? assignee.id : 'Unassigned'}`] : [] };
  },
};
