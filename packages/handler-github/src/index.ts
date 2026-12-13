// GitHub Issues (github.com): each note (or batch) becomes an issue in one repository,
// signed in with a fine-grained personal access token. GitHub's API can't attach files to
// issues, so there is no screenshot: the issue has the comment, the details and the full
// annotation JSON, which is also where teammates' pins are read from.

import {
  batchTitle, issueLabels, issueTitle, markdownBody, mdCode, mdDetails, notesFromMarkdown, validateConfig,
  type Annotation, type AnnotationResult, type ConfigCheck, type ConfigOption, type ConfigSchema,
  type Handler, type HandlerContext, type HandlerResult, type NoteReport, type TeamActionResult, type TeamNote, type TeamPerson,
} from '@agentic-ui/core';

export interface GitHubConfig {
  token: string;                // fine-grained personal access token
  repo: string;                 // owner/name
  assignee?: string;            // default assignee's login; empty leaves new issues unassigned
  labels: string;               // comma separated
  perBatch: boolean;
  showTeam?: boolean;           // show the team's open issues on the site's pages
}

export const GITHUB_CONFIG_SCHEMA: ConfigSchema = {
  type: 'object',
  properties: {
    token: {
      type: 'string', title: 'Fine-grained personal access token', writeOnly: true,
      description: 'Create one under GitHub → Settings → Developer settings → Fine-grained tokens, for the repository you file into, with Issues: Read and write, and a short expiry.',
    },
    repo: { type: 'string', title: 'Repository', 'x-options': true, 'x-depends': ['token'] },
    assignee: {
      type: 'string', title: 'Default assignee', 'x-options': true, 'x-depends': ['repo'], 'x-empty': 'Unassigned',
      description: 'Who new issues are assigned to. You can change it for each note. Only people with write access to the repository can be assigned.',
    },
    labels: { type: 'string', title: 'Labels', default: 'agentic-ui', description: 'Comma separated. The site\'s environment is added too. The first label is how teammates\' pins find the issues.' },
    perBatch: { type: 'boolean', title: 'One issue per batch', default: false, description: 'Off: one issue per note. On: one issue for the whole batch, for small polish passes.' },
    showTeam: {
      type: 'boolean', title: 'Show the team\'s issues on the page', default: true,
      description: 'Open issues filed from a site show as pins on its pages, for anyone with access to the repository, until someone picks one. Then only they and the reporter see it.',
    },
  },
  required: ['token', 'repo'],
};

/** A per-note assignee chosen in the note's popover, under `extensions.githubAssignee`. An empty login means "Unassigned". */
export interface GitHubAssignee { login: string }
export const ASSIGNEE_KEY = 'githubAssignee';

/** Stored on each annotation under `extensions.github`. */
export interface GitHubLink { repo: string; number: number; url: string }
export const LINK_KEY = 'github';

export interface GitHubHandlerOptions {
  /** Settings for the npm package. The extension passes them per send in `ctx.config` instead. */
  config?: Partial<GitHubConfig>;
  label?: string;
  /** Replaceable in tests. */
  fetch?: typeof fetch;
  /** The longest wait for a rate limit, in ms. */
  maxRetryAfterMs?: number;
}

const API = 'https://api.github.com';
/** GitHub refuses issue bodies over 65,536 characters. */
export const BODY_MAX = 65_536;
export const AGENT_CONTEXT = 'Agent context (annotation.json)';
const TEAM_PAGES = 3;

export class GitHubError extends Error {
  constructor(readonly status: number, message: string, readonly fields: string[] = []) { super(message); }
}

/** Inline code: page text in it can't mention anyone (@org/team), link another issue (owner/repo#1), or become HTML or emphasis. */
export const code = mdCode;
/** Core's detail lines as a list, the label in bold and every value in code. */
export const detailsMarkdown = mdDetails;

/** The issue's body: comment, details, then the JSON in a collapsed block. Shrinks the JSON to fit. */
export function bodyFor(batch: Annotation[]): string {
  return markdownBody(batch, {
    max: BODY_MAX, wrap: 'details',
    note: '_No screenshot: GitHub\'s API can\'t attach images to issues._',
    tooLarge: 'the annotation is too large to include, so this issue won\'t show as a pin for teammates.',
  });
}

/** The notes in an issue body's agent context block. */
export const notesFromBody = notesFromMarkdown;

function splitRepo(repo: string): { owner: string; name: string } {
  const m = /^\s*(?:https?:\/\/github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?\s*$/.exec(repo);
  if (!m) throw new GitHubError(0, `"${repo}" isn't a repository. Use owner/name, for example acme/shop.`, ['repo']);
  return { owner: m[1]!, name: m[2]! };
}

interface GhUser { login: string }
interface GhIssue {
  number: number; html_url: string; state: 'open' | 'closed'; body?: string | null;
  user?: GhUser | null; assignees?: GhUser[] | null; labels?: Array<{ name?: string } | string>; pull_request?: unknown;
}

export function gitHub(options: GitHubHandlerOptions = {}): Handler & {
  /** The repository's open issues filed from `origin`, as read-only notes: the unassigned ones, and the user's own. */
  teamNotes(config: Record<string, unknown>, origin: string): Promise<TeamNote[]>;
  /** Takes a teammate's issue: checks it now, then assigns the user if nobody has it. GitHub issues have no In Progress state to move to. */
  pick(config: Record<string, unknown>, number: number): Promise<TeamActionResult>;
  /** Gives back an issue the user picked: unassigns them. */
  release(config: Record<string, unknown>, number: number): Promise<TeamActionResult>;
} {
  const doFetch = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const maxRetryAfter = options.maxRetryAfterMs ?? 30_000;

  function settings(given: Record<string, unknown> | undefined): GitHubConfig {
    const v = validateConfig(GITHUB_CONFIG_SCHEMA, { ...options.config, ...given });
    if (!v.ok) throw new GitHubError(0, `GitHub settings are incomplete: ${Object.values(v.errors).join(' ')}`, Object.keys(v.errors));
    const c = v.value as unknown as GitHubConfig;
    const { owner, name } = splitRepo(c.repo);
    return { ...c, repo: `${owner}/${name}` };
  }

  async function call<T>(c: Pick<GitHubConfig, 'token'> & { repo?: string }, method: string, path: string, body?: unknown): Promise<{ data: T; headers: Headers }> {
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await doFetch(`${API}${path}`, {
          method,
          // Never mix in the user's signed-in GitHub session.
          credentials: 'omit',
          headers: {
            authorization: `Bearer ${c.token.trim()}`,
            accept: 'application/vnd.github+json',
            'x-github-api-version': '2022-11-28',
            ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
      } catch (err) {
        throw new GitHubError(0, `Couldn't reach GitHub (${err instanceof Error ? err.message : String(err)}). Check your connection, and allow access when Chrome asks.`);
      }
      const text = await res.text();
      let data: unknown;
      try { data = text ? JSON.parse(text) : undefined; } catch { data = undefined; }
      if (res.ok) return { data: data as T, headers: res.headers };
      const message = (data as { message?: string } | undefined)?.message ?? '';
      // Primary and secondary rate limits: 403 or 429, with retry-after or a reset time.
      const limited = res.status === 429 || (res.status === 403 && (res.headers.get('x-ratelimit-remaining') === '0' || res.headers.has('retry-after') || /rate limit/i.test(message)));
      if (limited) {
        const reset = Number(res.headers.get('x-ratelimit-reset'));
        const wait = res.headers.has('retry-after') ? Number(res.headers.get('retry-after')) * 1000 : reset ? reset * 1000 - Date.now() : 60_000;
        if (attempt < 2 && wait <= maxRetryAfter) { await new Promise((r) => setTimeout(r, Math.max(0, wait))); continue; }
        throw new GitHubError(429, `GitHub is rate limiting the token. Wait ${Math.ceil(Math.max(wait, 1000) / 60_000)} minute(s) and try again.`);
      }
      if (res.status === 401) {
        throw new GitHubError(401, 'GitHub rejected the token. It may have expired or been revoked. Create a new fine-grained token and update it in settings.', ['token']);
      }
      if (res.status === 403) {
        throw new GitHubError(403, `GitHub refused (403)${message ? `: ${message}` : ''}. Give the token Issues: Read and write on ${c.repo ?? 'the repository'}, or check that your account can open issues there.`, ['token']);
      }
      if (res.status === 404 && c.repo && path.startsWith(`/repos/${c.repo}`) && !/\/issues\/\d+/.test(path)) {
        throw new GitHubError(404, `GitHub couldn't find ${c.repo}, or the token wasn't granted it. Check the repository, and the token's repository access.`, ['repo']);
      }
      if (res.status === 410) throw new GitHubError(410, `Issues are turned off for ${c.repo ?? 'the repository'}.`, ['repo']);
      const details = ((data as { errors?: Array<{ message?: string; field?: string; code?: string }> } | undefined)?.errors ?? [])
        .map((e) => e.message ?? [e.field, e.code].filter(Boolean).join(' ')).filter(Boolean).join('; ');
      const fields = res.status === 422 && /assignee/i.test(details + message) ? ['assignee'] : [];
      throw new GitHubError(res.status, `GitHub returned ${res.status}${message ? `: ${message}` : ''}${details ? ` (${details})` : ''}`, fields);
    }
  }

  const get = async <T>(c: GitHubConfig, path: string) => (await call<T>(c, 'GET', path)).data;
  const repoPath = (c: GitHubConfig) => `/repos/${c.repo}`;

  /** Who the token belongs to, per token. */
  const selves = new Map<string, Promise<string>>();
  function me(c: Pick<GitHubConfig, 'token'>): Promise<string> {
    let hit = selves.get(c.token);
    if (!hit) {
      hit = call<GhUser>(c, 'GET', '/user').then((r) => r.data.login);
      hit.catch(() => selves.delete(c.token));
      selves.set(c.token, hit);
    }
    return hit;
  }

  const logins = (i: Pick<GhIssue, 'assignees'>) => (i.assignees ?? []).map((u) => u.login);
  const labelNames = (i: GhIssue) => (i.labels ?? []).map((l) => (typeof l === 'string' ? l : l.name ?? ''));
  const person = (login: string): TeamPerson => ({ id: login, name: login });

  function existing(a: Annotation): GitHubLink | undefined {
    const l = a.extensions?.[LINK_KEY] as GitHubLink | undefined;
    return l && typeof l.number === 'number' ? l : undefined;
  }

  function failure(err: unknown, total: number, done = 0): HandlerResult {
    const e = err instanceof GitHubError ? err : new GitHubError(0, err instanceof Error ? err.message : String(err));
    const settingsProblem = e.fields.length > 0 || e.status === 401 || e.status === 403;
    const prefix = done > 0 ? `Created ${done} of ${total} issues, then: ` : '';
    return { ok: false, message: prefix + e.message, ...(settingsProblem ? { fix: 'settings' as const } : {}), ...(e.fields.length ? { fields: e.fields } : {}) };
  }

  async function pages<T>(c: GitHubConfig, path: string, max: number): Promise<T[]> {
    const out: T[] = [];
    for (let page = 1; page <= max; page++) {
      const items = await get<T[]>(c, `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
      out.push(...(items ?? []));
      if (!items || items.length < 100) break;
    }
    return out;
  }

  async function teamNotes(raw: Record<string, unknown>, origin: string): Promise<TeamNote[]> {
    const c = settings(raw);
    const label = issueLabels(c.labels)[0] ?? 'agentic-ui';
    const user = await me(c).catch(() => '');
    const issues = await pages<GhIssue>(c, `${repoPath(c)}/issues?state=open&labels=${encodeURIComponent(label)}&sort=created&direction=desc`, TEAM_PAGES);
    const out: TeamNote[] = [];
    for (const i of issues) {
      if (i.pull_request) continue;
      const who = logins(i);
      const reporter = i.user?.login;
      // Free to pick, or the user's own: once picked, an issue is only for its assignees and its reporter.
      if (who.length && !(user && (who.includes(user) || reporter === user))) continue;
      const lines = [`Assignee: ${who.length ? who.join(', ') : 'Unassigned'}`, ...(reporter ? [`Reported by ${reporter}`] : [])];
      for (const a of notesFromBody(i.body)) {
        let from = '';
        try { from = new URL(a.page.url).origin; } catch { continue; }
        if (from !== origin) continue;
        // Held by someone else when any assignee isn't the user.
        const holder = who.find((l) => l !== user) ?? who[0];
        out.push({
          annotation: a, key: `#${i.number}`, url: i.html_url, status: who.length ? 'Assigned' : 'Open', done: false, lines,
          source: 'github',
          assignee: holder ? person(holder) : null,
          ...(reporter ? { reporter: person(reporter) } : {}),
          ...(user ? { yours: { assignee: who.length > 0 && who.every((l) => l === user), reporter: reporter === user } } : {}),
        });
      }
    }
    return out;
  }

  function actionFailure(err: unknown, what: string): TeamActionResult {
    const e = err instanceof GitHubError ? err : new GitHubError(0, err instanceof Error ? err.message : String(err));
    if (e.status === 404) return { ok: false, message: `${what}: the issue is gone, or you can't see it.` };
    return { ok: false, message: `${what}: ${e.message}` };
  }

  /**
   * Of the issue's assignees now, who was assigned first since it was last free. GitHub can't
   * assign only-if-unassigned, so two picks at once can both land; the events say who was first.
   */
  async function firstClaim(c: GitHubConfig, n: number, current: string[]): Promise<string | undefined> {
    type Ev = { id: number; event: string; assignee?: GhUser | null };
    const events = (await pages<Ev>(c, `${repoPath(c)}/issues/${n}/events`, 5)).sort((a, b) => a.id - b.id);
    // The last "assigned" event for each current assignee; the earliest of those is the claim.
    const last = new Map<string, number>();
    for (const e of events) if (e.event === 'assigned' && e.assignee && current.includes(e.assignee.login)) last.set(e.assignee.login, e.id);
    return [...last].sort((a, b) => a[1] - b[1])[0]?.[0];
  }

  async function pick(raw: Record<string, unknown>, n: number): Promise<TeamActionResult> {
    let c: GitHubConfig;
    try { c = settings(raw); } catch (err) { return { ok: false, message: (err as Error).message }; }
    const key = `#${n}`;
    try {
      const user = await me(c);
      const now = await get<GhIssue>(c, `${repoPath(c)}/issues/${n}`);
      if (now.state === 'closed') return { ok: false, message: `${key} is already closed.` };
      const other = logins(now).find((l) => l !== user);
      if (other) return { ok: false, message: `${other} already picked ${key}.` };
      if (!logins(now).includes(user)) {
        const after = (await call<GhIssue>(c, 'POST', `${repoPath(c)}/issues/${n}/assignees`, { assignees: [user] })).data;
        // GitHub ignores assignees who can't be assigned, and still answers 201.
        if (!logins(after).includes(user)) {
          return { ok: false, message: `GitHub didn't assign you to ${key}: only people with write or triage access to ${c.repo} can be assigned.` };
        }
        const rivals = logins(after).filter((l) => l !== user);
        if (rivals.length) {
          const first = await firstClaim(c, n, logins(after)).catch(() => rivals[0]);
          if (first !== user) {
            await call(c, 'DELETE', `${repoPath(c)}/issues/${n}/assignees`, { assignees: [user] }).catch(() => {});
            return { ok: false, message: `${first ?? rivals[0]} picked ${key} just before you.` };
          }
        }
      }
      return { ok: true, message: `You picked ${key}. It's assigned to you (GitHub issues have no In Progress state to move to).` };
    } catch (err) {
      return actionFailure(err, `Couldn't pick ${key}`);
    }
  }

  async function release(raw: Record<string, unknown>, n: number): Promise<TeamActionResult> {
    let c: GitHubConfig;
    try { c = settings(raw); } catch (err) { return { ok: false, message: (err as Error).message }; }
    const key = `#${n}`;
    try {
      const user = await me(c);
      const now = await get<GhIssue>(c, `${repoPath(c)}/issues/${n}`);
      const who = logins(now);
      if (!who.includes(user)) return { ok: false, message: who.length ? `${key} is ${who.join(', ')}'s now, not yours.` : `${key} isn't assigned to anyone.` };
      await call(c, 'DELETE', `${repoPath(c)}/issues/${n}/assignees`, { assignees: [user] });
      return { ok: true, message: `You released ${key}. Anyone on the team can pick it now.` };
    } catch (err) {
      return actionFailure(err, `Couldn't release ${key}`);
    }
  }

  return {
    name: 'github',
    label: options.label ?? 'Send to GitHub',
    schemaVersions: [1],
    twoWay: false,
    files: true,
    unfileCloses: true,
    configSchema: GITHUB_CONFIG_SCHEMA,

    async configOptions(field: string, raw: Record<string, unknown>): Promise<ConfigOption[]> {
      const c = { ...options.config, ...raw } as GitHubConfig;
      if (field === 'repo') {
        // A fine-grained token lists only the repositories it was granted.
        const repos = await pages<{ full_name: string; has_issues?: boolean; archived?: boolean }>(c, '/user/repos?sort=full_name', 10);
        return repos.filter((r) => r.has_issues !== false && !r.archived).map((r) => ({ value: r.full_name, label: r.full_name }));
      }
      if (field === 'assignee') {
        const s = { ...c, repo: `${splitRepo(c.repo).owner}/${splitRepo(c.repo).name}` };
        const people = await pages<GhUser>(s, `${repoPath(s)}/assignees`, 10);
        return people.map((u) => ({ value: u.login, label: u.login })).sort((a, b) => a.label.localeCompare(b.label));
      }
      return [];
    },

    async checkConfig(raw: Record<string, unknown>): Promise<ConfigCheck> {
      const c = { ...options.config, ...raw } as GitHubConfig;
      if (!c.token) return { ok: false, message: 'Fill in the token first.' };
      try {
        const login = (await call<GhUser>(c, 'GET', '/user')).data.login;
        return { ok: true, message: `Connected as ${login}.` };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    },

    async send(batch: Annotation[], ctx: HandlerContext): Promise<HandlerResult> {
      let c: GitHubConfig;
      try { c = settings(ctx.config); } catch (err) { return failure(err, batch.length); }
      const results: AnnotationResult[] = [];
      const report = async (r: AnnotationResult) => { results.push(r); await ctx.onResult?.(r); };
      const fresh: Annotation[] = [];
      for (const a of batch) {
        // Already filed (e.g. a batch interrupted after creating the issue): never a second one.
        const l = existing(a);
        if (l) await report({ id: a.id, ok: true, link: l.url, extensions: { [LINK_KEY]: l } });
        else fresh.push(a);
      }
      const groups = c.perBatch ? (fresh.length ? [fresh] : []) : fresh.map((a) => [a]);
      const numbers: number[] = [];
      const dropped = { labels: 0, assignee: 0 };
      for (const group of groups) {
        const first = group[0]!;
        const chosen = first.extensions?.[ASSIGNEE_KEY] as GitHubAssignee | undefined;
        const assignee = chosen ? chosen.login : c.assignee;
        // Plus the severity label the team maps the note's severity to, e.g. "severity: minor".
        const labels = [...new Set([...group.flatMap((a) => issueLabels(c.labels, a.build?.env)), ...(first.report?.trackers?.github ? [first.report.trackers.github] : [])])];
        let issue: GhIssue;
        try {
          issue = (await call<GhIssue>(c, 'POST', `${repoPath(c)}/issues`, {
            title: group.length === 1 ? issueTitle(first) : batchTitle(group),
            body: bodyFor(group),
            labels,
            ...(assignee ? { assignees: [assignee] } : {}),
          })).data;
        } catch (err) {
          const f = failure(err, groups.length, numbers.length);
          for (const a of groups.slice(groups.indexOf(group)).flat()) results.push({ id: a.id, ok: false, message: f.message! });
          return { ...f, results };
        }
        // Without push access GitHub silently drops labels and assignees.
        if (!labels.every((l) => labelNames(issue).includes(l))) dropped.labels++;
        if (assignee && !logins(issue).includes(assignee)) dropped.assignee++;
        numbers.push(issue.number);
        const link: GitHubLink = { repo: c.repo, number: issue.number, url: issue.html_url };
        for (const a of group) await report({ id: a.id, ok: true, link: link.url, extensions: { [LINK_KEY]: link } });
      }
      const all = [...new Set(results.map((r) => (r.extensions?.[LINK_KEY] as GitHubLink | undefined)?.number).filter((x): x is number => x !== undefined))];
      const n = all.length;
      const warnings = [
        dropped.labels ? `GitHub didn't add the labels (it drops them for accounts without triage or write access), so ${dropped.labels === 1 ? 'the issue' : 'those issues'} won't show as team pins.` : '',
        dropped.assignee ? 'GitHub didn\'t assign the issue: only people with write access to the repository can be assigned.' : '',
      ].filter(Boolean);
      return {
        ok: true,
        links: [...new Set(results.map((r) => r.link).filter((l): l is string => !!l))],
        results,
        message: [`Filed ${n} issue${n === 1 ? '' : 's'}: ${all.map((i) => `#${i}`).join(', ')}.`, ...warnings].join(' '),
      };
    },

    teamNotes,
    pick,
    release,

    /** Rewrites the notes' issues (title, body, severity label) from the notes as they are now. */
    async refile(batch: Annotation[], ctx: HandlerContext, was: Record<string, NoteReport | undefined> = {}): Promise<HandlerResult> {
      let c: GitHubConfig;
      try { c = settings(ctx.config); } catch (err) { return failure(err, batch.length); }
      const results: AnnotationResult[] = [];
      const updated: number[] = [];
      const errors: string[] = [];
      const byIssue = new Map<string, { link: GitHubLink; notes: Annotation[] }>();
      for (const a of batch) {
        const l = existing(a);
        if (!l) { results.push({ id: a.id, ok: false, message: 'This note has no GitHub issue yet.' }); continue; }
        const k = `${l.repo}#${l.number}`;
        byIssue.set(k, { link: l, notes: [...(byIssue.get(k)?.notes ?? []), a] });
      }
      for (const { link, notes } of byIssue.values()) {
        const first = notes[0]!;
        const path = `/repos/${link.repo}/issues/${link.number}`;
        const label = first.report?.trackers?.github;
        const old = was[first.id]?.trackers?.github;
        let message: string | undefined;
        try {
          await call(c, 'PATCH', path, { title: notes.length === 1 ? issueTitle(first) : batchTitle(notes), body: bodyFor(notes) });
          updated.push(link.number);
          // The severity label: the old one out, the new one in. Without triage access GitHub ignores these.
          if (old && old !== label) await call(c, 'DELETE', `${path}/labels/${encodeURIComponent(old)}`).catch(() => {});
          if (label && label !== old) await call(c, 'POST', `${path}/labels`, { labels: [label] }).catch(() => {});
        } catch (err) {
          const e = err instanceof GitHubError ? err : new GitHubError(0, err instanceof Error ? err.message : String(err));
          message = e.status === 404 || e.status === 410 ? `#${link.number} is gone from GitHub, or you can no longer see it.`
            : e.status === 403 ? `GitHub didn't let you edit #${link.number}: the token needs Issues read and write on ${link.repo}.`
              : `Couldn't update #${link.number}: ${e.message}`;
          errors.push(message);
        }
        for (const a of notes) results.push({ id: a.id, ok: !message, ...(message ? { message } : { link: link.url }) });
      }
      const done = updated.length ? `Updated ${updated.map((n) => `#${n}`).join(', ')} on GitHub.` : '';
      return { ok: errors.length === 0 && results.every((r) => r.ok), results, message: [done, ...errors].filter(Boolean).join(' ') || 'Nothing to update on GitHub.' };
    },

    /** Closes the notes' issues as not planned (GitHub's API can't delete issues). One already gone counts as done. */
    async unfile(batch: Annotation[], ctx: HandlerContext): Promise<HandlerResult> {
      let c: GitHubConfig;
      try { c = settings(ctx.config); } catch (err) { return failure(err, batch.length); }
      const results: AnnotationResult[] = [];
      const closed: number[] = [];
      const errors: string[] = [];
      const byIssue = new Map<string, { link: GitHubLink; notes: Annotation[] }>();
      for (const a of batch) {
        const l = existing(a);
        if (!l) { results.push({ id: a.id, ok: true }); continue; }
        const k = `${l.repo}#${l.number}`;
        const hit = byIssue.get(k) ?? { link: l, notes: [] };
        hit.notes.push(a);
        byIssue.set(k, hit);
      }
      for (const { link, notes } of byIssue.values()) {
        let message: string | undefined;
        try {
          await call(c, 'PATCH', `/repos/${link.repo}/issues/${link.number}`, { state: 'closed', state_reason: 'not_planned' });
          closed.push(link.number);
        } catch (err) {
          const e = err instanceof GitHubError ? err : new GitHubError(0, String(err));
          if (e.status === 404 || e.status === 410) closed.push(link.number);
          else message = `Couldn't close #${link.number}: ${e.message}`;
        }
        if (message) errors.push(message);
        for (const a of notes) results.push({ id: a.id, ok: !message, ...(message ? { message } : {}) });
      }
      const n = closed.length;
      const done = n ? `Closed ${n === 1 ? `#${closed[0]}` : `${n} issues (${closed.map((x) => `#${x}`).join(', ')})`} as not planned.` : '';
      return { ok: errors.length === 0, results, message: [done, ...errors].filter(Boolean).join(' ') || 'Nothing to close on GitHub.' };
    },
  };
}
