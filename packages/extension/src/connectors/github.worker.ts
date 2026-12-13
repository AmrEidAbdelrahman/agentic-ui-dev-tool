import { toMarkdown, validateConfig, type Annotation, type HandlerResult, type TeamActionResult, type TeamNote } from '@agentic-ui/core';
import { gitHub, GITHUB_CONFIG_SCHEMA } from '@agentic-ui/handler-github';
import type { GitHubUsers } from './github.js';
import { refileAction } from './refile.js';
import type { ConnectorWorker } from './types.js';

const handler = gitHub();

/** Assignable people per repository, so each popover doesn't ask again. */
const usersCache = new Map<string, { at: number; users: Promise<GitHubUsers['users']> }>();
const USERS_TTL = 5 * 60_000;

/** Recent answers per site, so several open tabs don't each ask GitHub. */
const teamCache = new Map<string, { at: number; notes: Promise<TeamNote[]> }>();
const TEAM_TTL = 30_000;
/** "#12" → 12. */
const issueNumber = (key: unknown) => Number(String(key).replace(/^#/, ''));

export const githubWorker: ConnectorWorker = {
  name: 'github',
  create: () => handler,
  actions: {
    /** Improve on a sent note: rewrites its issue. */
    'update-issues': refileAction(handler),
    /** The repository's open issues filed from this site, unless the user turned that off. */
    async team(ctx): Promise<TeamNote[]> {
      const config = await ctx.config();
      if (config.showTeam === false || !validateConfig(GITHUB_CONFIG_SCHEMA, config).ok) return [];
      const key = `${ctx.origin}|${String(config.repo)}`;
      const hit = teamCache.get(key);
      if (hit && Date.now() - hit.at < TEAM_TTL) return hit.notes;
      const notes = handler.teamNotes(config, ctx.origin).catch(() => []);
      teamCache.set(key, { at: Date.now(), notes });
      return notes;
    },
    /** Takes a teammate's issue, after checking GitHub: `{ key }`, e.g. "#12". */
    async pick(ctx, { key }): Promise<TeamActionResult> {
      const r = await handler.pick(await ctx.config(), issueNumber(key));
      teamCache.clear();
      return r;
    },
    /** Gives back an issue the user picked: `{ key }`. */
    async release(ctx, { key }): Promise<TeamActionResult> {
      const r = await handler.release(await ctx.config(), issueNumber(key));
      teamCache.clear();
      return r;
    },
    /** People who can be assigned in this site's repository, and the default assignee. */
    async users(ctx): Promise<GitHubUsers> {
      const config = await ctx.config();
      if (!config.repo || !config.token) return { users: [], defaultId: '' };
      const key = String(config.repo);
      let hit = usersCache.get(key);
      if (!hit || Date.now() - hit.at > USERS_TTL) {
        hit = { at: Date.now(), users: handler.configOptions!('assignee', config) };
        hit.users.catch(() => usersCache.delete(key));
        usersCache.set(key, hit);
      }
      return { users: await hit.users, defaultId: typeof config.assignee === 'string' ? config.assignee : '' };
    },
    /** Closes the issues of notes the user is deleting, as not planned: `{ ids }`. */
    async 'close-issues'(ctx, { ids }): Promise<HandlerResult> {
      const notes = (await Promise.all((Array.isArray(ids) ? ids : []).map((i) => ctx.note(String(i))))).filter((a): a is Annotation => !!a);
      const r = await handler.unfile!(notes, { config: await ctx.config(), toMarkdown });
      // The team's pins come from open issues: don't show a closed one from the cache.
      for (const k of [...teamCache.keys()]) if (k.startsWith(`${ctx.origin}|`)) teamCache.delete(k);
      return r;
    },
  },
};
