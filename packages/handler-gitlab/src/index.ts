// GitLab Issues (gitlab.com or self-managed): each note (or batch) becomes an issue in one
// project, signed in with a personal, group or project access token. Screenshots are uploaded
// to the project and shown in the description; the annotation JSON sits in a collapsed block
// at the end, which is also where teammates' pins are read from. Recorded flows become one
// issue with the video.

import {
  batchTitle, decodeDataUrl, flowFiles, flowMarkdown, flowTitle, imagesIn, issueLabels, issueTitle, markdownBody, megabytes, notesFromMarkdown, validateConfig,
  type Annotation, type AnnotationResult, type ConfigCheck, type ConfigOption, type ConfigSchema, type FlowFiled, type FlowIssue,
  type Handler, type HandlerContext, type HandlerResult, type NoteReport, type TeamActionResult, type TeamNote, type TeamPerson,
} from '@agentic-ui/core';

export interface GitLabConfig {
  url: string;                  // https://gitlab.com, or a self-managed instance
  token: string;                // access token with the api scope
  project: string;              // group/name (path with namespace)
  assignee?: string;            // default assignee's user ID; empty leaves new issues unassigned
  labels: string;               // comma separated
  perBatch: boolean;
  showTeam?: boolean;           // show the team's open issues on the site's pages
}

export const GITLAB_CONFIG_SCHEMA: ConfigSchema = {
  type: 'object',
  properties: {
    url: { type: 'string', title: 'GitLab URL', default: 'https://gitlab.com', format: 'uri', description: 'https://gitlab.com, or your self-managed GitLab, e.g. https://gitlab.acme.com.' },
    token: {
      type: 'string', title: 'Access token', writeOnly: true,
      description: 'A personal access token (Preferences → Access tokens), or a project access token, with the api scope and a short expiry.',
    },
    project: { type: 'string', title: 'Project', 'x-options': true, 'x-depends': ['url', 'token'] },
    assignee: {
      type: 'string', title: 'Default assignee', 'x-options': true, 'x-depends': ['project'], 'x-empty': 'Unassigned',
      description: 'Who new issues are assigned to. You can change it for each note.',
    },
    labels: { type: 'string', title: 'Labels', default: 'agentic-ui', description: 'Comma separated. The site\'s environment is added too. The first label is how teammates\' pins find the issues.' },
    perBatch: { type: 'boolean', title: 'One issue per batch', default: false, description: 'Off: one issue per note. On: one issue for the whole batch, for small polish passes.' },
    showTeam: {
      type: 'boolean', title: 'Show the team\'s issues on the page', default: true,
      description: 'Open issues filed from a site show as pins on its pages, for anyone with access to the project, until someone picks one. Then only they and the reporter see it.',
    },
  },
  required: ['url', 'token', 'project'],
};

/** A per-note assignee chosen in the note's popover, under `extensions.gitlabAssignee`. An empty id means "Unassigned". */
export interface GitLabAssignee { id: string; name?: string }
export const ASSIGNEE_KEY = 'gitlabAssignee';

/** Stored on each annotation under `extensions.gitlab`. */
export interface GitLabLink { project: string; iid: number; url: string }
export const LINK_KEY = 'gitlab';

export interface GitLabHandlerOptions {
  /** Settings for the npm package. The extension passes them per send in `ctx.config` instead. */
  config?: Partial<GitLabConfig>;
  label?: string;
  /** Replaceable in tests. */
  fetch?: typeof fetch;
  /** The longest wait for a rate limit, in ms. */
  maxRetryAfterMs?: number;
  /** Delay between upload retries, in ms. */
  retryDelayMs?: number;
}

/** GitLab's description limit is 1,048,576 characters; we stay well under it. */
export const DESCRIPTION_MAX = 200_000;
/** gitlab.com's attachment limit; self-managed instances may set less, and say so. */
export const UPLOAD_MAX = 100 * 1024 * 1024;
const TEAM_PAGES = 3;

export class GitLabError extends Error {
  constructor(readonly status: number, message: string, readonly fields: string[] = []) { super(message); }
}

/** The instance's base URL without a trailing slash, keeping a relative URL root (https://acme.com/gitlab). */
export function instanceBase(url: string): string {
  let u: URL;
  try { u = new URL((url || 'https://gitlab.com').trim()); } catch { throw new GitLabError(0, `"${url}" isn't a URL. Use https://gitlab.com or your GitLab's address.`, ['url']); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new GitLabError(0, `"${url}" isn't a web address.`, ['url']);
  // On gitlab.com any path is a pasted page; elsewhere it can be the instance's URL root, so only /-/… pages are dropped.
  const path = u.pathname.split('/-/')[0]!.replace(/\/+$/, '');
  return `${u.origin}${u.hostname === 'gitlab.com' ? '' : path}`;
}

/** "group/sub/name" from a path or a pasted project URL. */
export function projectPath(project: string, base?: string): string {
  let p = project.trim();
  if (/^https?:\/\//.test(p)) {
    try {
      const u = new URL(p);
      const root = base ? new URL(base).pathname.replace(/\/+$/, '') : '';
      p = u.pathname.slice(root.length);
    } catch { /* checked below */ }
  }
  p = p.split('/-/')[0]!.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '');
  if (!/^[\w.-]+(\/[\w.-]+)+$/.test(p)) throw new GitLabError(0, `"${project}" isn't a project. Use its path, for example acme/shop.`, ['project']);
  return p;
}

/** The issue's description: comment, details and screenshots, then the JSON in a collapsed block. */
export function descriptionFor(batch: Annotation[], shots: Array<string | undefined> = [], note?: string): string {
  return markdownBody(batch, {
    max: DESCRIPTION_MAX, wrap: 'details', shots, ...(note ? { note } : {}),
    tooLarge: 'the annotation is too large to include, so this issue won\'t show as a pin for teammates.',
  });
}

export const notesFromDescription = notesFromMarkdown;

interface GlUser { id: number; username: string; name?: string; state?: string }
interface GlIssue {
  iid: number; web_url: string; state: 'opened' | 'closed'; description?: string | null;
  author?: GlUser | null; assignees?: GlUser[] | null; labels?: string[];
}
interface GlUpload { markdown: string; url: string; full_path?: string }

export function gitLab(options: GitLabHandlerOptions = {}): Handler & {
  /** Files a recorded flow as one issue with the video uploaded. Throws GitLabError when it can't be created. */
  fileFlow(f: FlowIssue, config: Record<string, unknown>): Promise<FlowFiled>;
  /** The project's open issues filed from `origin`, as read-only notes: the unassigned ones, and the user's own. */
  teamNotes(config: Record<string, unknown>, origin: string): Promise<TeamNote[]>;
  /** Takes a teammate's issue: checks it now, then assigns the user if nobody has it. */
  pick(config: Record<string, unknown>, iid: number): Promise<TeamActionResult>;
  /** Gives back an issue the user picked: unassigns them. */
  release(config: Record<string, unknown>, iid: number): Promise<TeamActionResult>;
} {
  const doFetch = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const maxRetryAfter = options.maxRetryAfterMs ?? 30_000;
  const retryDelay = options.retryDelayMs ?? 1000;

  function settings(given: Record<string, unknown> | undefined): GitLabConfig {
    const v = validateConfig(GITLAB_CONFIG_SCHEMA, { ...options.config, ...given });
    if (!v.ok) throw new GitLabError(0, `GitLab settings are incomplete: ${Object.values(v.errors).join(' ')}`, Object.keys(v.errors));
    const c = v.value as unknown as GitLabConfig;
    const url = instanceBase(c.url);
    return { ...c, url, project: projectPath(c.project, url) };
  }

  type Conn = Pick<GitLabConfig, 'url' | 'token'> & { project?: string };

  async function call<T>(c: Conn, method: string, path: string, body?: unknown): Promise<{ data: T; headers: Headers }> {
    const form = body instanceof FormData;
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await doFetch(`${instanceBase(c.url)}/api/v4${path}`, {
          method,
          // Never mix in the user's signed-in GitLab session.
          credentials: 'omit',
          headers: {
            'private-token': c.token.trim(),
            accept: 'application/json',
            ...(body !== undefined && !form ? { 'content-type': 'application/json' } : {}),
          },
          ...(body !== undefined ? { body: form ? body : JSON.stringify(body) } : {}),
        });
      } catch (err) {
        throw new GitLabError(0, `Couldn't reach GitLab at ${c.url} (${err instanceof Error ? err.message : String(err)}). Check the URL and your connection, and allow access when Chrome asks.`);
      }
      const text = await res.text();
      let data: unknown;
      try { data = text ? JSON.parse(text) : undefined; } catch { data = undefined; }
      if (res.ok) return { data: data as T, headers: res.headers };
      const raw = (data as { message?: unknown; error?: unknown } | undefined);
      const message = typeof raw?.message === 'string' ? raw.message
        : raw?.message && typeof raw.message === 'object' ? Object.entries(raw.message as Record<string, unknown>).map(([k, v]) => `${k} ${Array.isArray(v) ? v.join(', ') : String(v)}`).join('; ')
        : typeof raw?.error === 'string' ? raw.error : '';
      if (res.status === 429) {
        const reset = Number(res.headers.get('ratelimit-reset'));
        const wait = res.headers.has('retry-after') ? Number(res.headers.get('retry-after')) * 1000 : reset ? reset * 1000 - Date.now() : 60_000;
        if (attempt < 2 && wait <= maxRetryAfter) { await new Promise((r) => setTimeout(r, Math.max(0, wait))); continue; }
        throw new GitLabError(429, `GitLab is rate limiting the token. Wait ${Math.ceil(Math.max(wait, 1000) / 60_000)} minute(s) and try again.`);
      }
      if (res.status === 401) {
        throw new GitLabError(401, 'GitLab rejected the token. It may have expired, been revoked, or belong to another GitLab. Create a new one with the api scope and update it in settings.', ['token']);
      }
      if (res.status === 403) {
        throw new GitLabError(403, `GitLab refused (403)${message ? `: ${message}` : ''}. The token needs the api scope, and your account at least the Planner or Reporter role on ${c.project ?? 'the project'} to label and assign issues.`, ['token']);
      }
      if (res.status === 404 && c.project && path.startsWith(`/projects/${encodeURIComponent(c.project)}`) && !/\/issues\/\d+/.test(path)) {
        throw new GitLabError(404, `GitLab couldn't find ${c.project}, or the token can't see it. Check the project path and the token's access.`, ['project']);
      }
      if (res.status === 413) throw new GitLabError(413, 'GitLab refused the file as too large for this instance.');
      const fields = /assignee/i.test(message) ? ['assignee'] : [];
      throw new GitLabError(res.status, `GitLab returned ${res.status}${message ? `: ${message}` : ''}`, fields);
    }
  }

  const get = async <T>(c: Conn, path: string) => (await call<T>(c, 'GET', path)).data;
  const projectApi = (c: Pick<GitLabConfig, 'project'>) => `/projects/${encodeURIComponent(c.project)}`;

  /** Who the token belongs to, per instance and token. */
  const selves = new Map<string, Promise<GlUser>>();
  function me(c: Conn): Promise<GlUser> {
    const k = `${instanceBase(c.url)}|${c.token}`;
    let hit = selves.get(k);
    if (!hit) {
      hit = get<GlUser>(c, '/user');
      hit.catch(() => selves.delete(k));
      selves.set(k, hit);
    }
    return hit;
  }

  const assigneeIds = (i: Pick<GlIssue, 'assignees'>) => (i.assignees ?? []).map((u) => u.id);
  const person = (u: GlUser): TeamPerson => ({ id: String(u.id), name: u.name || u.username });
  const nameOf = (u: GlUser) => u.name || `@${u.username}`;

  function existing(a: Annotation): GitLabLink | undefined {
    const l = a.extensions?.[LINK_KEY] as GitLabLink | undefined;
    return l && typeof l.iid === 'number' ? l : undefined;
  }

  function failure(err: unknown, total: number, done = 0): HandlerResult {
    const e = err instanceof GitLabError ? err : new GitLabError(0, err instanceof Error ? err.message : String(err));
    const settingsProblem = e.fields.length > 0 || e.status === 401 || e.status === 403;
    const prefix = done > 0 ? `Created ${done} of ${total} issues, then: ` : '';
    return { ok: false, message: prefix + e.message, ...(settingsProblem ? { fix: 'settings' as const } : {}), ...(e.fields.length ? { fields: e.fields } : {}) };
  }

  async function pages<T>(c: Conn, path: string, max: number): Promise<T[]> {
    const out: T[] = [];
    for (let page = 1; page <= max; page++) {
      const items = await get<T[]>(c, `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
      out.push(...(items ?? []));
      if (!items || items.length < 100) break;
    }
    return out;
  }

  /** Uploads one file to the project, retried; null when it can't. */
  async function upload(c: GitLabConfig, f: { name: string; blob: Blob }): Promise<GlUpload | null> {
    if (f.blob.size > UPLOAD_MAX) return null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const form = new FormData();
        form.append('file', f.blob, f.name);
        return (await call<GlUpload>(c, 'POST', `${projectApi(c)}/uploads`, form)).data;
      } catch (err) {
        if (err instanceof GitLabError && [401, 403, 404, 413].includes(err.status)) return null;
        if (attempt < 2) await new Promise((r) => setTimeout(r, retryDelay * (attempt + 1)));
      }
    }
    return null;
  }

  /** The screenshots of a group, uploaded: Markdown for each note (undefined where there was none or it failed). */
  async function screenshots(c: GitLabConfig, group: Annotation[]): Promise<{ shots: Array<string | undefined>; failed: number }> {
    const shots: Array<string | undefined> = [];
    let failed = 0;
    for (const [i, a] of group.entries()) {
      const shot = a.screenshot?.dataUrl ? decodeDataUrl(a.screenshot.dataUrl) : null;
      if (!shot) { shots.push(undefined); continue; }
      const name = group.length === 1 ? `screenshot.${shot.ext}` : `screenshot-${i + 1}.${shot.ext}`;
      const up = await upload(c, { name, blob: new Blob([shot.bytes as BlobPart], { type: shot.type }) });
      if (!up) failed++;
      shots.push(up?.markdown);
    }
    return { shots, failed };
  }

  async function createIssue(c: GitLabConfig, fields: { title: string; description: string; labels: string[]; assignee?: string }): Promise<GlIssue> {
    return (await call<GlIssue>(c, 'POST', `${projectApi(c)}/issues`, {
      title: fields.title,
      description: fields.description,
      labels: fields.labels.join(','),
      ...(fields.assignee ? { assignee_ids: [Number(fields.assignee)] } : {}),
    })).data;
  }

  async function fileFlow(f: FlowIssue, raw: Record<string, unknown>): Promise<FlowFiled> {
    const c = settings(raw);
    const tooBig = !!f.video && f.video.size > UPLOAD_MAX;
    const video = tooBig || !f.video ? null : await upload(c, { name: f.fileName ?? 'flow.mp4', blob: f.video });
    const extras: string[] = [];
    let extrasFailed = 0;
    for (const x of flowFiles(f)) {
      const up = await upload(c, x);
      if (up) extras.push(x.name.endsWith('.json') ? `[${x.name}](${up.url})` : `**${x.name.replace(/\.\w+$/, '')}**\n\n${up.markdown}`);
      else extrasFailed++;
    }
    const issue = await createIssue(c, {
      title: flowTitle(f),
      description: flowMarkdown(f, { max: DESCRIPTION_MAX, ...(video ? { video: video.markdown } : {}), files: extras }),
      labels: issueLabels(c.labels, f.env),
      ...(c.assignee ? { assignee: c.assignee } : {}),
    });
    const key = `#${issue.iid}`;
    const url = issue.web_url;
    if (!f.video) return { key, url, attached: !extrasFailed, message: extrasFailed ? `Filed issue ${key}, but the replay couldn't be uploaded.` : `Filed issue ${key} with the replay.` };
    if (tooBig) return { key, url, attached: false, message: `Filed issue ${key}, but the video (${megabytes(f.video!.size)}) is over the ${megabytes(UPLOAD_MAX)} GitLab takes. Download it from the recording and attach a shorter one.` };
    if (!video) return { key, url, attached: false, message: `Filed issue ${key}, but the video couldn't be uploaded. Download it from the recording and attach it by hand.` };
    return { key, url, attached: true, message: `Filed issue ${key} with the video${extrasFailed ? ', but some step screenshots couldn\'t be uploaded' : ''}.` };
  }

  async function teamNotes(raw: Record<string, unknown>, origin: string): Promise<TeamNote[]> {
    const c = settings(raw);
    const label = issueLabels(c.labels)[0] ?? 'agentic-ui';
    const user = await me(c).catch(() => null);
    const issues = await pages<GlIssue>(c, `${projectApi(c)}/issues?state=opened&labels=${encodeURIComponent(label)}&order_by=created_at&sort=desc`, TEAM_PAGES);
    const out: TeamNote[] = [];
    for (const i of issues) {
      const who = i.assignees ?? [];
      const reporter = i.author ?? undefined;
      const mine = (u: GlUser | undefined) => !!user && !!u && u.id === user.id;
      // Free to pick, or the user's own: once picked, an issue is only for its assignees and its reporter.
      if (who.length && !(who.some(mine) || mine(reporter))) continue;
      const lines = [`Assignee: ${who.length ? who.map(nameOf).join(', ') : 'Unassigned'}`, ...(reporter ? [`Reported by ${nameOf(reporter)}`] : [])];
      for (const a of notesFromDescription(i.description)) {
        let from = '';
        try { from = new URL(a.page.url).origin; } catch { continue; }
        if (from !== origin) continue;
        const holder = who.find((u) => !mine(u)) ?? who[0];
        out.push({
          annotation: a, key: `#${i.iid}`, url: i.web_url, status: who.length ? 'Assigned' : 'Open', done: false, lines,
          source: 'gitlab',
          assignee: holder ? person(holder) : null,
          ...(reporter ? { reporter: person(reporter) } : {}),
          ...(user ? { yours: { assignee: who.length > 0 && who.every(mine), reporter: mine(reporter) } } : {}),
        });
      }
    }
    return out;
  }

  function actionFailure(err: unknown, what: string): TeamActionResult {
    const e = err instanceof GitLabError ? err : new GitLabError(0, err instanceof Error ? err.message : String(err));
    if (e.status === 404) return { ok: false, message: `${what}: the issue is gone, or you can't see it.` };
    return { ok: false, message: `${what}: ${e.message}` };
  }

  const issuePath = (c: GitLabConfig, iid: number) => `${projectApi(c)}/issues/${iid}`;

  async function pick(raw: Record<string, unknown>, iid: number): Promise<TeamActionResult> {
    let c: GitLabConfig;
    try { c = settings(raw); } catch (err) { return { ok: false, message: (err as Error).message }; }
    const key = `#${iid}`;
    try {
      const user = await me(c);
      const now = await get<GlIssue>(c, issuePath(c, iid));
      if (now.state === 'closed') return { ok: false, message: `${key} is already closed.` };
      const other = (now.assignees ?? []).find((u) => u.id !== user.id);
      if (other) return { ok: false, message: `${nameOf(other)} already picked ${key}.` };
      if (!assigneeIds(now).includes(user.id)) {
        await call<GlIssue>(c, 'PUT', issuePath(c, iid), { assignee_ids: [user.id] });
        // GitLab can't assign only-if-unassigned: read it back, in case someone picked at the same moment.
        const after = await get<GlIssue>(c, issuePath(c, iid));
        if (!assigneeIds(after).includes(user.id)) {
          const rival = (after.assignees ?? [])[0];
          return { ok: false, message: rival ? `${nameOf(rival)} picked ${key} at the same moment.` : `GitLab didn't assign you to ${key}: your role on ${c.project} may be too low to assign issues.` };
        }
      }
      return { ok: true, message: `You picked ${key}. It's assigned to you.` };
    } catch (err) {
      return actionFailure(err, `Couldn't pick ${key}`);
    }
  }

  async function release(raw: Record<string, unknown>, iid: number): Promise<TeamActionResult> {
    let c: GitLabConfig;
    try { c = settings(raw); } catch (err) { return { ok: false, message: (err as Error).message }; }
    const key = `#${iid}`;
    try {
      const user = await me(c);
      const now = await get<GlIssue>(c, issuePath(c, iid));
      const ids = assigneeIds(now);
      if (!ids.includes(user.id)) return { ok: false, message: ids.length ? `${key} is ${(now.assignees ?? []).map(nameOf).join(', ')}'s now, not yours.` : `${key} isn't assigned to anyone.` };
      const rest = ids.filter((id) => id !== user.id);
      const after = (await call<GlIssue>(c, 'PUT', issuePath(c, iid), { assignee_ids: rest })).data;
      // GitLab documents "an empty value, or 0" for unassigning everyone: try 0 if the empty list didn't.
      if (!rest.length && after && assigneeIds(after).includes(user.id)) await call(c, 'PUT', issuePath(c, iid), { assignee_ids: [0] });
      return { ok: true, message: `You released ${key}. Anyone on the team can pick it now.` };
    } catch (err) {
      return actionFailure(err, `Couldn't release ${key}`);
    }
  }

  return {
    name: 'gitlab',
    label: options.label ?? 'Send to GitLab',
    schemaVersions: [1],
    twoWay: false,
    files: true,
    unfileCloses: true,
    configSchema: GITLAB_CONFIG_SCHEMA,

    async configOptions(field: string, raw: Record<string, unknown>): Promise<ConfigOption[]> {
      const given = { ...options.config, ...raw } as GitLabConfig;
      const c: Conn = { url: instanceBase(given.url), token: given.token };
      if (field === 'project') {
        // Projects the user can open issues in (Guest and up), most recently active first.
        const list = await pages<{ path_with_namespace: string; archived?: boolean; issues_enabled?: boolean }>(c, '/projects?membership=true&min_access_level=10&archived=false&order_by=last_activity_at', 5);
        return list.filter((p) => p.issues_enabled !== false && !p.archived).map((p) => ({ value: p.path_with_namespace, label: p.path_with_namespace }));
      }
      if (field === 'assignee') {
        const s = { ...c, project: projectPath(given.project, c.url) };
        const people = await pages<GlUser>(s, `${projectApi(s)}/members/all`, 10);
        const seen = new Map<number, GlUser>();
        for (const u of people) if ((u.state ?? 'active') === 'active' && !/_bot_|^project_\d+_bot|^group_\d+_bot/.test(u.username)) seen.set(u.id, u);
        return [...seen.values()].map((u) => ({ value: String(u.id), label: u.name ? `${u.name} (@${u.username})` : `@${u.username}` })).sort((a, b) => a.label.localeCompare(b.label));
      }
      return [];
    },

    async checkConfig(raw: Record<string, unknown>): Promise<ConfigCheck> {
      const given = { ...options.config, ...raw } as GitLabConfig;
      if (!given.token) return { ok: false, message: 'Fill in the token first.' };
      try {
        const c = { url: instanceBase(given.url), token: given.token };
        const u = await get<GlUser>(c, '/user');
        return { ok: true, message: `Connected to ${new URL(c.url).host} as @${u.username}.` };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    },

    async send(batch: Annotation[], ctx: HandlerContext): Promise<HandlerResult> {
      let c: GitLabConfig;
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
      const iids: number[] = [];
      const dropped = { labels: 0, assignee: 0, shots: 0 };
      for (const group of groups) {
        const first = group[0]!;
        const chosen = first.extensions?.[ASSIGNEE_KEY] as GitLabAssignee | undefined;
        const assignee = chosen ? chosen.id : c.assignee;
        // Plus the severity label the team maps the note's severity to, e.g. "severity: minor".
        const labels = [...new Set([...group.flatMap((a) => issueLabels(c.labels, a.build?.env)), ...(first.report?.trackers?.gitlab ? [first.report.trackers.gitlab] : [])])];
        let issue: GlIssue;
        try {
          // Uploaded first: the description shows them, and a failed upload never blocks the issue.
          const { shots, failed } = await screenshots(c, group);
          dropped.shots += failed;
          issue = await createIssue(c, {
            title: group.length === 1 ? issueTitle(first) : batchTitle(group),
            description: descriptionFor(group, shots, failed ? '_The screenshot couldn\'t be uploaded._' : undefined),
            labels, ...(assignee ? { assignee } : {}),
          });
        } catch (err) {
          const f = failure(err, groups.length, iids.length);
          for (const a of groups.slice(groups.indexOf(group)).flat()) results.push({ id: a.id, ok: false, message: f.message! });
          return { ...f, results };
        }
        // Guests can open issues, but GitLab drops their labels and assignees without an error.
        if (!labels.every((l) => (issue.labels ?? []).includes(l))) dropped.labels++;
        if (assignee && !assigneeIds(issue).includes(Number(assignee))) dropped.assignee++;
        iids.push(issue.iid);
        const link: GitLabLink = { project: c.project, iid: issue.iid, url: issue.web_url };
        for (const a of group) await report({ id: a.id, ok: true, link: link.url, extensions: { [LINK_KEY]: link } });
      }
      const all = [...new Set(results.map((r) => (r.extensions?.[LINK_KEY] as GitLabLink | undefined)?.iid).filter((x): x is number => x !== undefined))];
      const n = all.length;
      const warnings = [
        dropped.shots ? `${dropped.shots === 1 ? 'A screenshot' : `${dropped.shots} screenshots`} couldn't be uploaded.` : '',
        dropped.labels ? `GitLab didn't add the labels (your role on ${c.project} is too low to set them), so ${dropped.labels === 1 ? 'the issue' : 'those issues'} won't show as team pins.` : '',
        dropped.assignee ? 'GitLab didn\'t assign the issue: your role may be too low, or the person isn\'t a member of the project.' : '',
      ].filter(Boolean);
      return {
        ok: true,
        links: [...new Set(results.map((r) => r.link).filter((l): l is string => !!l))],
        results,
        message: [`Filed ${n} issue${n === 1 ? '' : 's'}: ${all.map((i) => `#${i}`).join(', ')}.`, ...warnings].join(' '),
      };
    },

    fileFlow,
    teamNotes,
    pick,
    release,

    /** Rewrites the notes' issues (title, description, severity label) from the notes as they are now; the uploaded screenshots stay. */
    async refile(batch: Annotation[], ctx: HandlerContext, was: Record<string, NoteReport | undefined> = {}): Promise<HandlerResult> {
      let c: GitLabConfig;
      try { c = settings(ctx.config); } catch (err) { return failure(err, batch.length); }
      const results: AnnotationResult[] = [];
      const updated: number[] = [];
      const errors: string[] = [];
      const byIssue = new Map<string, { link: GitLabLink; notes: Annotation[] }>();
      for (const a of batch) {
        const l = existing(a);
        if (!l) { results.push({ id: a.id, ok: false, message: 'This note has no GitLab issue yet.' }); continue; }
        const k = `${l.project}#${l.iid}`;
        byIssue.set(k, { link: l, notes: [...(byIssue.get(k)?.notes ?? []), a] });
      }
      for (const { link, notes } of byIssue.values()) {
        const first = notes[0]!;
        const path = `${projectApi(link)}/issues/${link.iid}`;
        const label = first.report?.trackers?.gitlab;
        const old = was[first.id]?.trackers?.gitlab;
        let message: string | undefined;
        try {
          const now = (await call<GlIssue>(c, 'GET', path)).data;
          await call(c, 'PUT', path, {
            title: notes.length === 1 ? issueTitle(first) : batchTitle(notes),
            description: descriptionFor(notes, imagesIn(now.description)),
            ...(label && label !== old ? { add_labels: label } : {}),
            ...(old && old !== label ? { remove_labels: old } : {}),
          });
          updated.push(link.iid);
        } catch (err) {
          const e = err instanceof GitLabError ? err : new GitLabError(0, err instanceof Error ? err.message : String(err));
          message = e.status === 404 ? `#${link.iid} is gone from GitLab, or you can no longer see it.`
            : e.status === 403 ? `GitLab didn't let you edit #${link.iid}: it needs at least the Reporter role on ${link.project}.`
              : `Couldn't update #${link.iid}: ${e.message}`;
          errors.push(message);
        }
        for (const a of notes) results.push({ id: a.id, ok: !message, ...(message ? { message } : { link: link.url }) });
      }
      const done = updated.length ? `Updated ${updated.map((n) => `#${n}`).join(', ')} in GitLab.` : '';
      return { ok: errors.length === 0 && results.every((r) => r.ok), results, message: [done, ...errors].filter(Boolean).join(' ') || 'Nothing to update in GitLab.' };
    },

    /** Closes the notes' issues (deleting needs the Owner role). One already gone counts as done. */
    async unfile(batch: Annotation[], ctx: HandlerContext): Promise<HandlerResult> {
      let c: GitLabConfig;
      try { c = settings(ctx.config); } catch (err) { return failure(err, batch.length); }
      const results: AnnotationResult[] = [];
      const closed: number[] = [];
      const errors: string[] = [];
      const byIssue = new Map<string, { link: GitLabLink; notes: Annotation[] }>();
      for (const a of batch) {
        const l = existing(a);
        if (!l) { results.push({ id: a.id, ok: true }); continue; }
        const k = `${l.project}#${l.iid}`;
        const hit = byIssue.get(k) ?? { link: l, notes: [] };
        hit.notes.push(a);
        byIssue.set(k, hit);
      }
      for (const { link, notes } of byIssue.values()) {
        let message: string | undefined;
        try {
          await call(c, 'PUT', `/projects/${encodeURIComponent(link.project)}/issues/${link.iid}`, { state_event: 'close' });
          closed.push(link.iid);
        } catch (err) {
          const e = err instanceof GitLabError ? err : new GitLabError(0, String(err));
          if (e.status === 404) closed.push(link.iid);
          else message = `Couldn't close #${link.iid}: ${e.message}`;
        }
        if (message) errors.push(message);
        for (const a of notes) results.push({ id: a.id, ok: !message, ...(message ? { message } : {}) });
      }
      const n = closed.length;
      const done = n ? `Closed ${n === 1 ? `#${closed[0]}` : `${n} issues (${closed.map((x) => `#${x}`).join(', ')})`} in GitLab.` : '';
      return { ok: errors.length === 0, results, message: [done, ...errors].filter(Boolean).join(' ') || 'Nothing to close in GitLab.' };
    },
  };
}
