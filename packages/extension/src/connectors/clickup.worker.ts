import { applyResult, toMarkdown, validateConfig, type Annotation, type HandlerResult, type TeamActionResult, type TeamNote, type TeamStatusList } from '@agentic-ui/core';
import { CLICKUP_CONFIG_SCHEMA, clickup, ClickUpError, LINK_KEY, taskUrl, type ClickUpLink } from '@agentic-ui/handler-clickup';
import type { FlowFileReply } from '../flow/messages.js';
import { deleteFlowVideo, flowFileName, flowVideo, getFlow, putFlow, videoless } from '../flow/store.js';
import { replayForIssue } from '../flow/replay.js';
import { siteSettings } from '../shared.js';
import type { ClickUpUsers } from './clickup.js';
import { refileAction } from './refile.js';
import type { ConnectorWorker } from './types.js';

const handler = clickup();

/** List members per list, so each popover doesn't ask again. */
const usersCache = new Map<string, { at: number; users: Promise<ClickUpUsers['users']> }>();
const USERS_TTL = 5 * 60_000;

/** Recent answers per site, so several open tabs don't each ask ClickUp. */
const teamCache = new Map<string, { at: number; notes: Promise<TeamNote[]> }>();
const TEAM_TTL = 30_000;

/** Runs a team action, then drops the cached pins: everyone's change. */
const fresh = async (r: Promise<TeamActionResult>) => { const out = await r; teamCache.clear(); return out; };

export const clickupWorker: ConnectorWorker = {
  name: 'clickup',
  create: () => handler,
  actions: {
    /** Improve on a sent note: rewrites its task. */
    'update-tasks': refileAction(handler),
    /** The list's open tasks filed from this site, unless the user turned that off. */
    async team(ctx): Promise<TeamNote[]> {
      const config = await ctx.config();
      if (config.showTeam === false || !validateConfig(CLICKUP_CONFIG_SCHEMA, config).ok) return [];
      const key = `${ctx.origin}|${String(config.list)}`;
      const hit = teamCache.get(key);
      if (hit && Date.now() - hit.at < TEAM_TTL) return hit.notes;
      const notes = handler.teamNotes(config, ctx.origin).catch(() => []);
      teamCache.set(key, { at: Date.now(), notes });
      return notes;
    },
    /** Takes a teammate's task, after checking ClickUp: `{ key }`, the task ID. */
    pick: async (ctx, { key }) => fresh(handler.pick(await ctx.config(), String(key))),
    /** Gives back a task the user picked: `{ key }`. */
    release: async (ctx, { key }) => fresh(handler.release(await ctx.config(), String(key))),
    /** Moves the user's own task on in the flow: start, review (deployed), resolve, reopen with `{ reason, screenshot }`. */
    start: async (ctx, { key }) => fresh(handler.start(await ctx.config(), String(key))),
    review: async (ctx, { key }) => fresh(handler.review(await ctx.config(), String(key))),
    resolve: async (ctx, { key }) => fresh(handler.resolve(await ctx.config(), String(key))),
    reopen: async (ctx, { key, reason, screenshot }) =>
      fresh(handler.reopen(await ctx.config(), String(key), String(reason ?? ''), typeof screenshot === 'string' ? screenshot : undefined)),
    /** The list's other statuses, for the note menu: `{ key }`. */
    async statuses(ctx, { key }): Promise<TeamStatusList> {
      return handler.statuses(await ctx.config(), String(key));
    },
    /** Moves the task to a status `statuses` gave: `{ key, to }`. */
    'set-status': async (ctx, { key, to }) => fresh(handler.setStatus(await ctx.config(), String(key), String(to ?? ''))),
    /** Members of this site's list, and the default assignee. */
    async users(ctx): Promise<ClickUpUsers> {
      const config = await ctx.config();
      if (!config.list || !config.token) return { users: [], defaultId: '', defaultName: '' };
      const key = String(config.list);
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
    /** Files a recorded flow as one task with its video: `{ id, title, description, steps }`. */
    async 'file-flow'(ctx, { id, title, description, steps: stepIds }): Promise<FlowFileReply> {
      const flow = await getFlow(String(id));
      const video = flow && (await flowVideo(flow.id));
      // A replay-only recording (kept minutes, or a Firefox flow) has no video; any other flow needs its video.
      if (!flow || (!video && !videoless(flow))) return { ok: false, message: 'The recording is gone. Record the flow again.' };
      // Sent before (e.g. the page reloaded after): never a second task.
      if (flow.issue) return { ok: true, message: `Already filed as ${flow.issue.key}.`, key: flow.issue.key, link: flow.issue.url, recordingKept: true };
      const env = (await siteSettings(ctx.origin)).env;
      const steps = (await Promise.all((Array.isArray(stepIds) ? stepIds : []).map((s) => ctx.note(String(s)))))
        .filter((a): a is Annotation => !!a && a.flow?.id === flow.id)
        .sort((a, b) => a.flow!.step - b.flow!.step);
      const config = await ctx.config();
      try {
        const r = await handler.fileFlow({
          title: String(title ?? ''), description: String(description ?? ''), ...(video ? { video, fileName: flowFileName(flow) } : {}),
          page: flow.page, startedAt: new Date(flow.startedAt).toISOString(), ...(flow.durationMs !== undefined ? { durationMs: flow.durationMs } : {}),
          size: { width: flow.width, height: flow.height }, ...(env ? { env } : {}),
          steps, events: flow.events ?? [], ...(flow.counts ? { counts: flow.counts } : {}),
          ...(await replayForIssue(flow, String(title ?? ''), steps)),
        }, config);
        await putFlow({ ...flow, issue: { key: r.key, url: r.url } });
        // The steps are filed in the flow's task: linked to it, no longer drafts.
        const link: ClickUpLink = { id: r.key, url: taskUrl(r.key) };
        for (const a of steps) await ctx.updateNote(a.id, (n) => applyResult(n, handler, { ok: true, link: r.url, extensions: { [LINK_KEY]: link } }));
        // The task has the video now: don't keep a second copy in the browser.
        if (r.attached) await deleteFlowVideo(flow.id).catch(() => {});
        return { ok: true, message: r.message, key: r.key, link: r.url, recordingKept: !r.attached };
      } catch (err) {
        const settings = err instanceof ClickUpError && (err.fields.length > 0 || err.status === 401 || err.status === 403);
        return { ok: false, message: err instanceof Error ? err.message : String(err), ...(settings ? { fix: 'settings' as const } : {}) };
      }
    },
    /** Closes the tasks of notes the user is deleting: `{ ids }`. */
    async 'close-tasks'(ctx, { ids }): Promise<HandlerResult> {
      const notes = (await Promise.all((Array.isArray(ids) ? ids : []).map((i) => ctx.note(String(i))))).filter((a): a is Annotation => !!a);
      const r = await handler.unfile!(notes, { config: await ctx.config(), toMarkdown });
      // The team's pins come from open tasks: don't show a closed one from the cache.
      for (const k of [...teamCache.keys()]) if (k.startsWith(`${ctx.origin}|`)) teamCache.delete(k);
      return r;
    },
  },
};
