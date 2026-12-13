import type { ConfigOption, TeamNote } from '@agentic-ui/core';
import { ASSIGNEE_KEY, JIRA_CONFIG_SCHEMA, type JiraAssignee, type JiraLink } from '@agentic-ui/handler-jira';
import { hostPattern } from '../shared.js';
import type { Connector } from './types.js';

/** The assignee choice that means "use the default from settings" (no entry on the note). */
const DEFAULT_ASSIGNEE = '__default';

/** The `users` action's reply (jira.worker.ts). */
export interface JiraUsers { users: ConfigOption[]; defaultId: string; defaultName: string }

/** The "Default" choice names who that is; a default not among the project's people still isn't "project default". */
function defaultLabel(r: JiraUsers): string {
  if (!r.defaultId) return 'Default (project default)';
  return r.defaultName ? `Default (${r.defaultName})` : 'Default (from settings)';
}

/** Jira Cloud: issues per note or per batch, with screenshots attached and a per-note assignee. Sending is in jira.worker.ts. */
export const jiraConnector: Connector = {
  name: 'jira',
  label: 'Send to Jira',
  title: 'Jira',
  twoWay: false,
  files: true,
  runs: 'worker',
  kind: 'destination',
  settings: {
    schema: JIRA_CONFIG_SCHEMA,
    // The site, plus the API gateway for scoped tokens.
    hosts(v) {
      const hosts: string[] = [];
      if (typeof v.site === 'string' && /^https?:\/\//.test(v.site)) { try { hosts.push(hostPattern(v.site)); } catch { /* invalid */ } }
      if (v.tokenKind === 'scoped') hosts.push('https://api.atlassian.com/*');
      return hosts;
    },
  },
  siteSchema: {
    type: 'object',
    properties: {
      project: { type: 'string', title: 'Jira project for this site', description: 'Project key, e.g. SHOP. Leave empty to use the Jira settings.' },
    },
  },
  sendNow: true,
  flow: { action: 'file-flow' },
  refile: { action: 'update-issues' },
  unfile: { action: 'delete-issues', noun: 'issue' },
  teamNotes: (ctx) => ctx.call<TeamNote[]>('team'),
  team: { pick: 'pick', release: 'release', start: 'start', review: 'review', resolve: 'resolve', reopen: 'reopen', statuses: 'statuses', status: 'set-status' },
  reshoot: { action: 'replace-screenshot' },

  noteFields(ctx) {
    let users: ConfigOption[] = [];
    return [{
      id: 'jira-assignee',
      label: 'Assignee',
      kind: 'select',
      visible: () => ctx.available(),
      async options() {
        const r = await ctx.call<JiraUsers>('users');
        users = r.users;
        return [{ value: DEFAULT_ASSIGNEE, label: defaultLabel(r) }, ...r.users, { value: '', label: 'Unassigned' }];
      },
      initial: (a) => (a?.extensions?.[ASSIGNEE_KEY] as JiraAssignee | undefined)?.accountId ?? DEFAULT_ASSIGNEE,
      apply(a, value) {
        const extensions = { ...a.extensions };
        if (value === DEFAULT_ASSIGNEE) delete extensions[ASSIGNEE_KEY];
        else extensions[ASSIGNEE_KEY] = { accountId: String(value), displayName: users.find((u) => u.value === value)?.label ?? (value ? String(value) : 'Unassigned') } satisfies JiraAssignee;
        return { ...a, extensions };
      },
    }];
  },

  describe(a) {
    const assignee = a.extensions?.[ASSIGNEE_KEY] as JiraAssignee | undefined;
    const link = a.extensions?.jira as JiraLink | undefined;
    return {
      info: assignee ? [`Assignee: ${assignee.accountId ? assignee.displayName ?? assignee.accountId : 'Unassigned'}`] : [],
      actions: link?.attachments === 'failed' || link?.attachments === 'pending' ? [{ label: 'Retry attachments', action: 'retry-attachments' }] : [],
    };
  },
};
