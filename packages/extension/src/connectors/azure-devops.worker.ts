import { applyResult, toMarkdown, validateConfig, type Annotation, type HandlerResult, type TeamActionResult, type TeamNote, type TeamStatusList } from '@agentic-ui/core';
import { AZURE_DEVOPS_CONFIG_SCHEMA, azureDevOps, AzureDevOpsError, LINK_KEY, type AzureDevOpsLink } from '@agentic-ui/handler-azure-devops';
import type { FlowFileReply } from '../flow/messages.js';
import { deleteFlowVideo, flowFileName, flowVideo, getFlow, putFlow, videoless } from '../flow/store.js';
import { replayForIssue } from '../flow/replay.js';
import { siteSettings } from '../shared.js';
import type { AzureDevOpsUsers } from './azure-devops.js';
import { refileAction } from './refile.js';
import type { ConnectorWorker } from './types.js';

const handler = azureDevOps();

/** People in the project's teams, per org and project, so each popover doesn't ask again. */
const usersCache = new Map<string, { at: number; users: Promise<AzureDevOpsUsers['users']> }>();
const USERS_TTL = 5 * 60_000;

/** Recent answers per site, so several open tabs don't each ask Azure DevOps. */
const teamCache = new Map<string, { at: number; notes: Promise<TeamNote[]> }>();
const TEAM_TTL = 30_000;
/** "#1234" → 1234. */
const itemId = (key: unknown) => Number(String(key).replace(/^#/, ''));

export const azureDevOpsWorker: ConnectorWorker = {
  name: 'azure-devops',
  create: () => handler,
  actions: {
    /** Improve on a sent note: rewrites its issue. */
    'update-issues': refileAction(handler),
    /** The project's open work items filed from this site, unless the user turned that off. */
    async team(ctx): Promise<TeamNote[]> {
      const config = await ctx.config();
      if (config.showTeam === false || !validateConfig(AZURE_DEVOPS_CONFIG_SCHEMA, config).ok) return [];
      const key = `${ctx.origin}|${String(config.org)}|${String(config.project)}`;
      const hit = teamCache.get(key);
      if (hit && Date.now() - hit.at < TEAM_TTL) return hit.notes;
      const notes = handler.teamNotes(config, ctx.origin).catch(() => []);
      teamCache.set(key, { at: Date.now(), notes });
      return notes;
    },
    /** Takes a teammate's work item, after checking Azure DevOps: `{ key }`, e.g. "#1234". */
    async pick(ctx, { key }): Promise<TeamActionResult> {
      const r = await handler.pick(await ctx.config(), itemId(key));
      teamCache.clear();
      return r;
    },
    /** Gives back a work item the user picked: `{ key }`. */
    async release(ctx, { key }): Promise<TeamActionResult> {
      const r = await handler.release(await ctx.config(), itemId(key));
      teamCache.clear();
      return r;
    },
    /** Moves the user's own work item on in the flow: start, review (deployed), resolve, reopen with `{ reason }`. Everyone's pins change, so the cache goes. */
    async start(ctx, { key }): Promise<TeamActionResult> {
      const r = await handler.start(await ctx.config(), itemId(key));
      teamCache.clear();
      return r;
    },
    async review(ctx, { key }): Promise<TeamActionResult> {
      const r = await handler.review(await ctx.config(), itemId(key));
      teamCache.clear();
      return r;
    },
    async resolve(ctx, { key }): Promise<TeamActionResult> {
      const r = await handler.resolve(await ctx.config(), itemId(key));
      teamCache.clear();
      return r;
    },
    /** The statuses the ticket can move to now, for the note menu: `{ key }`. */
    async statuses(ctx, { key }): Promise<TeamStatusList> {
      return handler.statuses(await ctx.config(), itemId(key));
    },
    /** Moves the ticket to a status `statuses` gave: `{ key, to }`. Everyone's pins change, so the cache goes. */
    async 'set-status'(ctx, { key, to }): Promise<TeamActionResult> {
      const r = await handler.setStatus(await ctx.config(), itemId(key), String(to ?? ''));
      teamCache.clear();
      return r;
    },
    /** Swaps the screenshot on the note's record for the one it has now, or removes it: `{ note }`. */
    async 'replace-screenshot'(ctx, { note }): Promise<HandlerResult> {
      if (!note || typeof note !== 'object') return { ok: false, message: 'Note not found.' };
      return handler.reshoot!(note as Annotation, { config: await ctx.config(), toMarkdown });
    },
    async reopen(ctx, { key, reason, screenshot }): Promise<TeamActionResult> {
      const r = await handler.reopen(await ctx.config(), itemId(key), String(reason ?? ''), typeof screenshot === 'string' ? screenshot : undefined);
      teamCache.clear();
      return r;
    },
    /** People who can be picked as assignee in this site's project, and the default assignee. */
    async users(ctx): Promise<AzureDevOpsUsers> {
      const config = await ctx.config();
      if (!config.project) return { users: [], defaultId: '', defaultName: '' };
      const key = `${String(config.org)}|${String(config.project)}`;
      let hit = usersCache.get(key);
      if (!hit || Date.now() - hit.at > USERS_TTL) {
        hit = { at: Date.now(), users: handler.configOptions!('assignee', config) };
        hit.users.catch(() => usersCache.delete(key));
        usersCache.set(key, hit);
      }
      const users = await hit.users;
      const defaultId = typeof config.assignee === 'string' ? config.assignee : '';
      return { users, defaultId, defaultName: users.find((u) => u.value === defaultId)?.label ?? '' };
    },
    /** Files a recorded flow as one work item with its video: `{ id, title, description, steps }`. */
    async 'file-flow'(ctx, { id, title, description, steps: stepIds }): Promise<FlowFileReply> {
      const flow = await getFlow(String(id));
      const video = flow && (await flowVideo(flow.id));
      // A replay-only recording (kept minutes, or a Firefox flow) has no video; any other flow needs its video.
      if (!flow || (!video && !videoless(flow))) return { ok: false, message: 'The recording is gone. Record the flow again.' };
      // Sent before (e.g. the page reloaded after): never a second work item.
      if (flow.issue) return { ok: true, message: `Already filed as ${flow.issue.key}.`, key: flow.issue.key, link: flow.issue.url, recordingKept: true };
      const env = (await siteSettings(ctx.origin)).env;
      const steps = (await Promise.all((Array.isArray(stepIds) ? stepIds : []).map((s) => ctx.note(String(s)))))
        .filter((a): a is Annotation => !!a && a.flow?.id === flow.id)
        .sort((a, b) => a.flow!.step - b.flow!.step);
      try {
        const r = await handler.fileFlow({
          title: String(title ?? ''), description: String(description ?? ''), ...(video ? { video, fileName: flowFileName(flow) } : {}),
          page: flow.page, startedAt: new Date(flow.startedAt).toISOString(), ...(flow.durationMs !== undefined ? { durationMs: flow.durationMs } : {}),
          size: { width: flow.width, height: flow.height }, ...(env ? { env } : {}),
          steps, events: flow.events ?? [], ...(flow.counts ? { counts: flow.counts } : {}),
          ...(await replayForIssue(flow, String(title ?? ''), steps)),
        }, await ctx.config());
        await putFlow({ ...flow, issue: { key: r.key, url: r.url } });
        // The steps are filed in the flow's work item: linked to it, no longer drafts.
        const link: AzureDevOpsLink = { id: Number(r.key.replace('#', '')), url: r.url, attachments: r.attached ? 'done' : 'failed' };
        for (const a of steps) await ctx.updateNote(a.id, (n) => applyResult(n, handler, { ok: true, link: r.url, extensions: { [LINK_KEY]: link } }));
        // The work item has the video now: don't keep a second copy in the browser.
        if (r.attached) await deleteFlowVideo(flow.id).catch(() => {});
        return { ok: true, message: r.message, key: r.key, link: r.url, recordingKept: !r.attached };
      } catch (err) {
        const settings = err instanceof AzureDevOpsError && (err.fields.length > 0 || err.status === 401 || err.status === 403);
        return { ok: false, message: err instanceof Error ? err.message : String(err), ...(settings ? { fix: 'settings' as const } : {}) };
      }
    },
    /** Moves the work items of notes the user is deleting to the Recycle Bin: `{ ids }`. */
    async 'delete-items'(ctx, { ids }): Promise<HandlerResult> {
      const notes = (await Promise.all((Array.isArray(ids) ? ids : []).map((i) => ctx.note(String(i))))).filter((a): a is Annotation => !!a);
      const r = await handler.unfile!(notes, { config: await ctx.config(), toMarkdown });
      // The team's pins come from open work items: don't show a deleted one from the cache.
      for (const k of [...teamCache.keys()]) if (k.startsWith(`${ctx.origin}|`)) teamCache.delete(k);
      return r;
    },
    /** Uploads a filed note's screenshot and JSON again. */
    async 'retry-attachments'(ctx, { id }) {
      const note = await ctx.note(String(id));
      if (!note) return { ok: false, message: 'Note not found.' };
      const r = await handler.retryAttachments(note, await ctx.config());
      await ctx.updateNote(String(id), (a) => applyResult(a, handler, r));
      const link = r.extensions?.[LINK_KEY] as AzureDevOpsLink | undefined;
      const ok = r.ok && link?.attachments === 'done';
      return { ok, message: ok ? `Attached the files to #${link!.id}.` : r.message ?? 'Retry failed.' };
    },
  },
};
