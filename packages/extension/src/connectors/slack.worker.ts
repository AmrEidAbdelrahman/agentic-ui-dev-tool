import { applyResult, toMarkdown, type Annotation, type HandlerResult } from '@agentic-ui/core';
import { slack, SlackError, LINK_KEY, type SlackLink } from '@agentic-ui/handler-slack';
import type { FlowFileReply } from '../flow/messages.js';
import { flowFileName, flowVideo, getFlow, putFlow, videoless } from '../flow/store.js';
import { replayForIssue } from '../flow/replay.js';
import { siteSettings } from '../shared.js';
import type { ConnectorWorker } from './types.js';

const handler = slack();

export const slackWorker: ConnectorWorker = {
  name: 'slack',
  create: () => handler,
  actions: {
    /**
     * Posts a recorded flow as one message with its video: `{ id, title, description, steps }`.
     * The video stays in the browser (as with Claude Code), so the flow can still go to a tracker;
     * when a tracker took it first, the message links that issue instead.
     */
    async 'file-flow'(ctx, { id, title, description, steps: stepIds }): Promise<FlowFileReply> {
      const flow = await getFlow(String(id));
      if (!flow) return { ok: false, message: 'The recording is gone. Record the flow again.' };
      if (flow.slack) return { ok: true, message: 'Already posted to Slack.', key: 'Slack', link: flow.slack.url, recordingKept: true };
      const video = await flowVideo(flow.id);
      if (!video && !flow.issue && !videoless(flow)) return { ok: false, message: 'The recording is gone. Record the flow again.' };
      const env = (await siteSettings(ctx.origin)).env;
      const steps = (await Promise.all((Array.isArray(stepIds) ? stepIds : []).map((s) => ctx.note(String(s)))))
        .filter((a): a is Annotation => !!a && a.flow?.id === flow.id)
        .sort((a, b) => a.flow!.step - b.flow!.step);
      try {
        const r = await handler.fileFlow({
          title: String(title ?? ''), description: String(description ?? ''), video, fileName: flowFileName(flow),
          page: flow.page, startedAt: new Date(flow.startedAt).toISOString(), ...(flow.durationMs !== undefined ? { durationMs: flow.durationMs } : {}),
          size: { width: flow.width, height: flow.height }, ...(env ? { env } : {}),
          steps, events: flow.events ?? [], ...(flow.counts ? { counts: flow.counts } : {}),
          ...(await replayForIssue(flow, String(title ?? ''), steps)),
          ...(flow.issue ? { filedAs: flow.issue } : {}),
        }, await ctx.config());
        // Read again: a tracker may have filed the flow meanwhile.
        const now = (await getFlow(flow.id)) ?? flow;
        await putFlow({ ...now, slack: { url: r.url } });
        for (const a of steps) await ctx.updateNote(a.id, (n) => applyResult(n, handler, { ok: true, link: r.url }));
        return { ok: true, message: r.message, key: r.key, link: r.url, recordingKept: true };
      } catch (err) {
        const settings = err instanceof SlackError && err.fields.length > 0;
        return { ok: false, message: err instanceof Error ? err.message : String(err), ...(settings ? { fix: 'settings' as const } : {}) };
      }
    },
    /** Deletes the Slack messages of notes the user is deleting: `{ ids }`. */
    async 'delete-messages'(ctx, { ids }): Promise<HandlerResult> {
      const notes = (await Promise.all((Array.isArray(ids) ? ids : []).map((i) => ctx.note(String(i))))).filter((a): a is Annotation => !!a);
      return handler.unfile!(notes, { config: await ctx.config(), toMarkdown });
    },
    /** Posts a note's thread files (annotation.json, maybe the screenshot) again. */
    async 'retry-attachments'(ctx, { id }) {
      const note = await ctx.note(String(id));
      if (!note) return { ok: false, message: 'Note not found.' };
      const r = await handler.retryAttachments(note, await ctx.config());
      await ctx.updateNote(String(id), (a) => applyResult(a, handler, r));
      const link = r.extensions?.[LINK_KEY] as SlackLink | undefined;
      const ok = r.ok && !!link && 'attachments' in link && link.attachments === 'done';
      return { ok, message: ok ? 'Added the files to the Slack thread.' : r.message ?? 'Retry failed.' };
    },
  },
};
