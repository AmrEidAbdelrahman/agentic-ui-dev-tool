import type { ConfigOption, TeamNote } from '@agentic-ui/core';
import { ASSIGNEE_KEY, AZURE_DEVOPS_CONFIG_SCHEMA, type AzureDevOpsAssignee, type AzureDevOpsLink } from '@agentic-ui/handler-azure-devops';
import { hostPattern } from '../shared.js';
import type { Connector } from './types.js';

/** The assignee choice that means "use the default from settings" (no entry on the note). */
const DEFAULT_ASSIGNEE = '__default';

/** The `users` action's reply (azure-devops.worker.ts). */
export interface AzureDevOpsUsers { users: ConfigOption[]; defaultId: string; defaultName: string }

function defaultLabel(r: AzureDevOpsUsers): string {
  if (!r.defaultId) return 'Default (unassigned)';
  return r.defaultName ? `Default (${r.defaultName})` : 'Default (from settings)';
}

/** Azure DevOps Services: work items per note or per batch, with screenshots attached and a per-note assignee. Sending is in azure-devops.worker.ts. */
export const azureDevOpsConnector: Connector = {
  name: 'azure-devops',
  label: 'Send to Azure DevOps',
  title: 'Azure DevOps',
  twoWay: false,
  files: true,
  runs: 'worker',
  // Off until chosen: most teams use one tracker, and Jira is on by default.
  kind: 'destination',
  settings: {
    schema: AZURE_DEVOPS_CONFIG_SCHEMA,
    hosts(v) {
      if (typeof v.org !== 'string' || !/^https?:\/\//.test(v.org)) return [];
      try { return [hostPattern(v.org)]; } catch { return []; }
    },
  },
  siteSchema: {
    type: 'object',
    properties: {
      project: { type: 'string', title: 'Azure DevOps project for this site', description: 'Project name. Leave empty to use the Azure DevOps settings.' },
      areaPath: { type: 'string', title: 'Area path for this site', description: 'For example Shop\\Web. Leave empty to use the Azure DevOps settings.' },
    },
  },
  sendNow: true,
  flow: { action: 'file-flow' },
  refile: { action: 'update-issues' },
  unfile: { action: 'delete-items', noun: 'work item' },
  teamNotes: (ctx) => ctx.call<TeamNote[]>('team'),
  team: { pick: 'pick', release: 'release', start: 'start', review: 'review', resolve: 'resolve', reopen: 'reopen', statuses: 'statuses', status: 'set-status' },
  reshoot: { action: 'replace-screenshot' },

  noteFields(ctx) {
    let users: ConfigOption[] = [];
    return [{
      id: 'azure-devops-assignee',
      label: 'Assignee',
      kind: 'select',
      visible: () => ctx.available(),
      async options() {
        const r = await ctx.call<AzureDevOpsUsers>('users');
        users = r.users;
        return [{ value: DEFAULT_ASSIGNEE, label: defaultLabel(r) }, ...r.users, { value: '', label: 'Unassigned' }];
      },
      initial: (a) => (a?.extensions?.[ASSIGNEE_KEY] as AzureDevOpsAssignee | undefined)?.uniqueName ?? DEFAULT_ASSIGNEE,
      apply(a, value) {
        const extensions = { ...a.extensions };
        if (value === DEFAULT_ASSIGNEE) delete extensions[ASSIGNEE_KEY];
        else extensions[ASSIGNEE_KEY] = { uniqueName: String(value), displayName: users.find((u) => u.value === value)?.label ?? (value ? String(value) : 'Unassigned') } satisfies AzureDevOpsAssignee;
        return { ...a, extensions };
      },
    }];
  },

  describe(a) {
    const assignee = a.extensions?.[ASSIGNEE_KEY] as AzureDevOpsAssignee | undefined;
    const link = a.extensions?.azureDevOps as AzureDevOpsLink | undefined;
    return {
      info: assignee ? [`Assignee: ${assignee.uniqueName ? assignee.displayName ?? assignee.uniqueName : 'Unassigned'}`] : [],
      actions: link?.attachments === 'failed' || link?.attachments === 'pending' ? [{ label: 'Retry attachments', action: 'retry-attachments' }] : [],
    };
  },
};
