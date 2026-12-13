// ClickUp: each note (or batch) becomes a task in one list, signed in with a personal API
// token. Screenshots and annotation.json are attached to the task; the annotation JSON also
// sits under a heading at the end of the description, which is where teammates' pins are read
// from. Recorded flows become one task with the video attached.

import {
  batchTitle, flowFiles, flowMarkdown, flowTitle, issueLabels, issueTitle, markdownBody, megabytes, noteFiles, notesFromMarkdown, validateConfig, decodeDataUrl,
  type Annotation, type AnnotationResult, type ConfigCheck, type ConfigOption, type ConfigSchema, type FlowFiled, type FlowIssue,
  type Handler, type HandlerContext, type HandlerResult, type TeamActionResult, type TeamNote, type TeamPerson, type TeamStage, type TeamStatusList,
} from '@agentic-ui/core';

export interface ClickUpConfig {
  token: string;                // personal API token (pk_…)
  workspace?: string;           // workspace (team) ID, to choose the space
  space?: string;               // space ID, to choose the list
  list: string;                 // list ID: where tasks are created
  assignee?: string;            // default assignee's user ID; empty leaves new tasks unassigned
  tags: string;                 // comma separated
  perBatch: boolean;
  showTeam?: boolean;           // show the team's open tasks on the site's pages
  reviewStatus?: string;        // the status a deployed fix waits in for its reporter; empty finds it by name
}

export const CLICKUP_CONFIG_SCHEMA: ConfigSchema = {
  type: 'object',
  properties: {
    token: {
      type: 'string', title: 'Personal API token', writeOnly: true,
      description: 'In ClickUp, click your avatar, then Preferences → ClickUp API → Create token. It starts with pk_ and acts as you.',
    },
    workspace: { type: 'string', title: 'Workspace', 'x-options': true, 'x-depends': ['token'] },
    space: { type: 'string', title: 'Space', 'x-options': true, 'x-depends': ['workspace'] },
    list: { type: 'string', title: 'List', 'x-options': true, 'x-depends': ['space'], description: 'Where new tasks go.' },
    assignee: {
      type: 'string', title: 'Default assignee', 'x-options': true, 'x-depends': ['list'], 'x-empty': 'Unassigned',
      description: 'Who new tasks are assigned to. You can change it for each note.',
    },
    tags: { type: 'string', title: 'Tags', default: 'agentic-ui', description: 'Comma separated. The site\'s environment is added too. The first tag is how teammates\' pins find the tasks.' },
    perBatch: { type: 'boolean', title: 'One task per batch', default: false, description: 'Off: one task per note. On: one task for the whole batch, for small polish passes.' },
    showTeam: {
      type: 'boolean', title: 'Show the team\'s tasks on the page', default: true,
      description: 'Open tasks filed from a site show as pins on its pages, for anyone in the team, until someone picks one. Then only they and the reporter see it.',
    },
    reviewStatus: {
      type: 'string', title: 'Review status', 'x-options': true, 'x-depends': ['list'], 'x-empty': 'Find it by name',
      description: 'Where a task waits once its fix is deployed, for its reporter to check. Empty: the first status named like "review", "QA" or "testing".',
    },
  },
  required: ['token', 'list'],
};

/** A per-note assignee chosen in the note's popover, under `extensions.clickupAssignee`. An empty id means "Unassigned". */
export interface ClickUpAssignee { id: string; name?: string }
export const ASSIGNEE_KEY = 'clickupAssignee';

/** Stored on each annotation under `extensions.clickup`. */
export interface ClickUpLink { id: string; url: string }
export const LINK_KEY = 'clickup';

export interface ClickUpHandlerOptions {
  /** Settings for the npm package. The extension passes them per send in `ctx.config` instead. */
  config?: Partial<ClickUpConfig>;
  label?: string;
  /** Replaceable in tests. */
  fetch?: typeof fetch;
}

export const API = 'https://api.clickup.com/api/v2';
/** Our own cap on the description, so a huge batch doesn't make an unreadable task. */
export const DESCRIPTION_MAX = 50_000;
/** The largest file we upload. */
export const UPLOAD_MAX = 100 * 1024 * 1024;
const TEAM_PAGES = 3;
/** Status names that read as "deployed, waiting to be checked". */
const REVIEW_NAME = /review|\bqa\b|test|verif/i;
const PAST: Record<string, string> = { start: 'started', review: 'moved to review', resolve: 'resolved', reopen: 'sent back' };

export class ClickUpError extends Error {
  constructor(readonly status: number, message: string, readonly fields: string[] = [], readonly code = '') { super(message); }
}

/** A task's link: the plain /t/<id> address works for every workspace, custom task IDs or not. */
export const taskUrl = (id: string) => `https://app.clickup.com/t/${id}`;

/** The task's description: comment and details, then the JSON under a heading. Screenshots are attachments. */
export function descriptionFor(batch: Annotation[], note?: string): string {
  return markdownBody(batch, {
    max: DESCRIPTION_MAX, wrap: 'heading', ...(note ? { note } : {}),
    tooLarge: 'the annotation is too large to include; it\'s in annotation.json, attached. This task won\'t show as a pin for teammates.',
  });
}

export const notesFromDescription = notesFromMarkdown;

interface CuUser { id: number; username?: string | null; email?: string }
interface CuStatus { status: string; type: string; orderindex?: number | string }
interface CuTask {
  id: string; name?: string; url?: string; markdown_description?: string | null; description?: string | null;
  status?: CuStatus | null; assignees?: CuUser[]; creator?: CuUser | null; list?: { id: string } | null;
}

/** Where a status sits in the tester/developer flow. ClickUp's status types: open, custom, done, closed. */
export function stageOf(c: Pick<ClickUpConfig, 'reviewStatus'>, s: Pick<CuStatus, 'status' | 'type'> | null | undefined): TeamStage | undefined {
  if (!s) return undefined;
  if (s.type === 'open') return 'todo';
  if (s.type === 'done' || s.type === 'closed') return 'done';
  if (s.type === 'custom') return isReviewStatus(c, s.status) ? 'review' : 'progress';
  return undefined;
}

export function isReviewStatus(c: Pick<ClickUpConfig, 'reviewStatus'>, name: string | undefined): boolean {
  if (!name) return false;
  return c.reviewStatus ? name.trim().toLowerCase() === c.reviewStatus.trim().toLowerCase() : REVIEW_NAME.test(name);
}

/** A file name for a screenshot taken now, e.g. not-fixed-2026-12-01-1630.webp. */
function stampedName(prefix: string, ext: string): string {
  const d = new Date();
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${prefix}-${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}.${ext}`;
}

/** The note's severity as a ClickUp priority (1 urgent … 4 low), from the team's mapping; undefined when there is none. */
export function clickupPriority(a: Annotation): number | undefined {
  const n = Number(a.report?.trackers?.clickup);
  return Number.isInteger(n) && n >= 1 && n <= 4 ? n : undefined;
}

export function clickup(options: ClickUpHandlerOptions = {}): Handler & {
  /** Files a recorded flow as one task with the video attached. Throws ClickUpError when it can't be created. */
  fileFlow(f: FlowIssue, config: Record<string, unknown>): Promise<FlowFiled>;
  /** The list's open tasks filed from `origin`, as read-only notes: the unassigned ones, and the user's own. */
  teamNotes(config: Record<string, unknown>, origin: string): Promise<TeamNote[]>;
  /** Takes a teammate's task: checks it now and assigns the user if nobody has it. */
  pick(config: Record<string, unknown>, id: string): Promise<TeamActionResult>;
  /** Gives back a task the user picked: unassigns them, and moves it back to the list's first open status if it was in progress. */
  release(config: Record<string, unknown>, id: string): Promise<TeamActionResult>;
  /** The assignee moves it to in progress (sent to a coding agent). */
  start(config: Record<string, unknown>, id: string): Promise<TeamActionResult>;
  /** The assignee marks it deployed: the review status. */
  review(config: Record<string, unknown>, id: string): Promise<TeamActionResult>;
  /** The reporter closes it as fixed. */
  resolve(config: Record<string, unknown>, id: string): Promise<TeamActionResult>;
  /** The reporter sends it back as not fixed, with a reason and a screenshot of the page now. */
  reopen(config: Record<string, unknown>, id: string, reason: string, screenshot?: string): Promise<TeamActionResult>;
  /** The list's statuses, for the note menu's Change status. */
  statuses(config: Record<string, unknown>, id: string): Promise<TeamStatusList>;
  /** Moves the task to one of the list's statuses, by name. */
  setStatus(config: Record<string, unknown>, id: string, status: string): Promise<TeamActionResult>;
} {
  const doFetch = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));

  function settings(given: Record<string, unknown> | undefined): ClickUpConfig {
    const v = validateConfig(CLICKUP_CONFIG_SCHEMA, { ...options.config, ...given });
    if (!v.ok) throw new ClickUpError(0, `ClickUp settings are incomplete: ${Object.values(v.errors).join(' ')}`, Object.keys(v.errors));
    return v.value as unknown as ClickUpConfig;
  }

  async function call<T>(c: Pick<ClickUpConfig, 'token'>, method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    const form = body instanceof FormData;
    try {
      res = await doFetch(`${API}${path}`, {
        method,
        credentials: 'omit',
        // Personal tokens go as they are; OAuth tokens would be "Bearer …".
        headers: { authorization: c.token.trim(), accept: 'application/json', ...(body !== undefined && !form ? { 'content-type': 'application/json' } : {}) },
        ...(body !== undefined ? { body: form ? body : JSON.stringify(body) } : {}),
      });
    } catch (err) {
      throw new ClickUpError(0, `Couldn't reach ClickUp (${err instanceof Error ? err.message : String(err)}). Check your connection, and allow access when Chrome asks.`);
    }
    const text = await res.text();
    let data: unknown;
    try { data = text ? JSON.parse(text) : {}; } catch { data = {}; }
    if (res.ok) return data as T;
    const e = data as { err?: string; ECODE?: string };
    const code = String(e.ECODE ?? '');
    const message = e.err ?? '';
    if (res.status === 401 && /team not authorized|not authorized for this team/i.test(message)) {
      throw new ClickUpError(401, 'The API token can\'t see that workspace. Choose another one, or use a token from a member of it.', ['workspace'], code);
    }
    if (res.status === 401 || /^OAUTH_/.test(code)) {
      throw new ClickUpError(401, 'ClickUp rejected the API token. It may have been regenerated or deleted. Create a new one under Preferences → ClickUp API and update it in settings.', ['token'], code);
    }
    if (res.status === 403) throw new ClickUpError(403, `ClickUp refused${message ? `: ${message}` : ''}. Check you can create tasks in the list.`, ['list'], code);
    if (res.status === 404) throw new ClickUpError(404, message || 'Not found.', [], code);
    if (res.status === 429) throw new ClickUpError(429, 'ClickUp is rate limiting the API token. Wait a minute and try again.', [], code);
    const fields = /list/i.test(message) ? ['list'] : /assignee/i.test(message) ? ['assignee'] : [];
    throw new ClickUpError(res.status, `ClickUp returned an error${message ? `: ${message}` : ` (${res.status})`}`, fields, code);
  }

  /** Who the token belongs to, per token. */
  const selves = new Map<string, Promise<CuUser>>();
  function me(c: Pick<ClickUpConfig, 'token'>): Promise<CuUser> {
    let hit = selves.get(c.token);
    if (!hit) {
      hit = call<{ user: CuUser }>(c, 'GET', '/user').then((d) => d.user);
      hit.catch(() => selves.delete(c.token));
      selves.set(c.token, hit);
    }
    return hit;
  }

  /** A list's statuses, in board order, per list. */
  const statusCache = new Map<string, { at: number; statuses: Promise<CuStatus[]> }>();
  function listStatuses(c: ClickUpConfig, list: string): Promise<CuStatus[]> {
    const hit = statusCache.get(list);
    if (hit && Date.now() - hit.at < 5 * 60_000) return hit.statuses;
    const statuses = call<{ statuses?: CuStatus[] }>(c, 'GET', `/list/${encodeURIComponent(list)}`)
      .then((d) => [...(d.statuses ?? [])].sort((a, b) => Number(a.orderindex ?? 0) - Number(b.orderindex ?? 0)));
    statuses.catch(() => statusCache.delete(list));
    statusCache.set(list, { at: Date.now(), statuses });
    return statuses;
  }

  const taskNow = (c: ClickUpConfig, id: string) => call<CuTask>(c, 'GET', `/task/${encodeURIComponent(id)}`);
  const update = (c: ClickUpConfig, id: string, body: Record<string, unknown>) => call<CuTask>(c, 'PUT', `/task/${encodeURIComponent(id)}`, body);

  /** Attaches one file to a task. Returns false when it's too big or the upload failed. */
  async function attach(c: ClickUpConfig, task: string, f: { name: string; blob: Blob }): Promise<boolean> {
    if (f.blob.size > UPLOAD_MAX) return false;
    const form = new FormData();
    form.append('attachment', f.blob, f.name);
    try {
      await call(c, 'POST', `/task/${encodeURIComponent(task)}/attachment`, form);
      return true;
    } catch {
      return false;
    }
  }

  async function createTask(c: ClickUpConfig, f: { name: string; markdown: string; tags: string[]; assignee?: string; priority?: number }): Promise<CuTask> {
    const assignee = f.assignee ? Number(f.assignee) : NaN;
    const task = await call<CuTask>(c, 'POST', `/list/${encodeURIComponent(c.list)}/task`, {
      name: f.name,
      markdown_content: f.markdown,
      tags: f.tags,
      ...(Number.isFinite(assignee) ? { assignees: [assignee] } : {}),
      ...(f.priority ? { priority: f.priority } : {}),
    });
    if (!task?.id) throw new ClickUpError(0, 'ClickUp didn\'t create the task.');
    return task;
  }

  async function fileFlow(f: FlowIssue, raw: Record<string, unknown>): Promise<FlowFiled> {
    const c = settings(raw);
    const files = flowFiles(f);
    const task = await createTask(c, {
      name: flowTitle(f),
      markdown: flowMarkdown(f, { max: DESCRIPTION_MAX, ...(f.video ? { video: `The video is attached: ${f.fileName ?? 'flow.mp4'}` } : {}), files: [`Attached: ${files.map((x) => x.name).join(', ')}.`] }),
      tags: issueLabels(c.tags, f.env),
      ...(c.assignee ? { assignee: c.assignee } : {}),
    });
    const key = task.id;
    const url = taskUrl(task.id);
    let extrasFailed = 0;
    for (const x of files) if (!(await attach(c, task.id, x))) extrasFailed++;
    if (!f.video) return { key, url, attached: !extrasFailed, message: extrasFailed ? `Filed ${key}, but some files couldn't be attached.` : `Filed ${key} with the replay.` };
    if (f.video.size > UPLOAD_MAX) return { key, url, attached: false, message: `Filed ${key}, but the video (${megabytes(f.video.size)}) is over the ${megabytes(UPLOAD_MAX)} the extension uploads. Download it from the recording and attach a shorter one.` };
    const video = await attach(c, task.id, { name: f.fileName ?? 'flow.mp4', blob: f.video });
    if (!video) return { key, url, attached: false, message: `Filed ${key}, but the video couldn't be attached. Download it from the recording and attach it by hand.` };
    return { key, url, attached: true, message: `Filed ${key} with the video${extrasFailed ? ', but some step screenshots couldn\'t be attached' : ''}.` };
  }

  const nameOf = (u: CuUser) => u.username || u.email || 'Someone';
  const person = (u: CuUser): TeamPerson => ({ id: String(u.id), name: nameOf(u) });

  function existing(a: Annotation): ClickUpLink | undefined {
    const l = a.extensions?.[LINK_KEY] as ClickUpLink | undefined;
    return l && typeof l.id === 'string' ? l : undefined;
  }

  function failure(err: unknown, total: number, done = 0): HandlerResult {
    const e = err instanceof ClickUpError ? err : new ClickUpError(0, err instanceof Error ? err.message : String(err));
    const settingsProblem = e.fields.length > 0 || e.status === 401 || e.status === 403;
    const prefix = done > 0 ? `Created ${done} of ${total} tasks, then: ` : '';
    return { ok: false, message: prefix + e.message, ...(settingsProblem ? { fix: 'settings' as const } : {}), ...(e.fields.length ? { fields: e.fields } : {}) };
  }

  async function teamNotes(raw: Record<string, unknown>, origin: string): Promise<TeamNote[]> {
    const c = settings(raw);
    const tag = issueLabels(c.tags)[0] ?? 'agentic-ui';
    const user = await me(c).catch(() => null);
    const tasks: CuTask[] = [];
    for (let page = 0; page < TEAM_PAGES; page++) {
      const q = new URLSearchParams({ page: String(page), include_markdown_description: 'true', subtasks: 'true', order_by: 'created', reverse: 'true' });
      q.append('tags[]', tag);
      const d = await call<{ tasks?: CuTask[]; last_page?: boolean }>(c, 'GET', `/list/${encodeURIComponent(c.list)}/task?${q}`);
      tasks.push(...(d.tasks ?? []));
      if (d.last_page !== false || !(d.tasks ?? []).length) break;
    }
    const out: TeamNote[] = [];
    for (const t of tasks) {
      const stage = stageOf(c, t.status);
      if (stage === 'done') continue;
      const assignee = t.assignees?.[0] ?? null;
      const reporter = t.creator ?? undefined;
      const mine = (u: CuUser | null | undefined) => !!user && !!u && String(u.id) === String(user.id);
      const anyMine = (t.assignees ?? []).some(mine);
      // Free to pick, or the user's own: once picked, a task is only for its assignee and its reporter.
      if (assignee && !(anyMine || mine(reporter))) continue;
      const lines = [`Assignee: ${assignee ? (t.assignees ?? []).map(nameOf).join(', ') : 'Unassigned'}`, ...(reporter ? [`Reported by ${nameOf(reporter)}`] : [])];
      for (const a of notesFromDescription(t.markdown_description ?? t.description)) {
        let from = '';
        try { from = new URL(a.page.url).origin; } catch { continue; }
        if (from !== origin) continue;
        out.push({
          annotation: a, key: t.id, url: taskUrl(t.id), status: t.status?.status ?? 'Open', done: false, lines,
          source: 'clickup',
          assignee: assignee ? person(anyMine ? (t.assignees ?? []).find(mine)! : assignee) : null,
          ...(reporter ? { reporter: person(reporter) } : {}),
          ...(user ? { yours: { assignee: anyMine, reporter: mine(reporter) } } : {}),
          ...(stage ? { stage } : {}),
        });
      }
    }
    return out;
  }

  function actionFailure(err: unknown, what: string): TeamActionResult {
    const e = err instanceof ClickUpError ? err : new ClickUpError(0, err instanceof Error ? err.message : String(err));
    if (e.status === 404) return { ok: false, message: `${what}: the task is gone, or you can't see it.` };
    return { ok: false, message: `${what}: ${e.message}` };
  }

  /** The first status of the list in the stage, in board order. */
  async function statusIn(c: ClickUpConfig, t: CuTask, stage: TeamStage): Promise<CuStatus | undefined> {
    if (!t.list?.id) return undefined;
    const all = await listStatuses(c, t.list.id);
    if (stage === 'done') return all.find((s) => s.type === 'done') ?? all.find((s) => s.type === 'closed');
    return all.find((s) => stageOf(c, s) === stage);
  }

  async function pick(raw: Record<string, unknown>, id: string): Promise<TeamActionResult> {
    let c: ClickUpConfig;
    try { c = settings(raw); } catch (err) { return { ok: false, message: (err as Error).message }; }
    try {
      const user = await me(c);
      const now = await taskNow(c, id);
      if (stageOf(c, now.status) === 'done') return { ok: false, message: `${id} is already ${now.status?.status ?? 'closed'}.` };
      const others = (now.assignees ?? []).filter((u) => String(u.id) !== String(user.id));
      if (others.length) return { ok: false, message: `${nameOf(others[0]!)} already picked ${id}.` };
      if (!(now.assignees ?? []).length) {
        await update(c, id, { assignees: { add: [user.id], rem: [] } });
        // ClickUp can't assign only-if-unassigned, and a task takes several assignees: read it back.
        const after = await taskNow(c, id);
        const first = (after.assignees ?? []).find((u) => String(u.id) !== String(user.id));
        if (first) {
          await update(c, id, { assignees: { add: [], rem: [user.id] } }).catch(() => {});
          return { ok: false, message: `${nameOf(first)} picked ${id} at the same moment.` };
        }
      }
      return { ok: true, message: `You picked ${id}.` };
    } catch (err) {
      return actionFailure(err, `Couldn't pick ${id}`);
    }
  }

  async function release(raw: Record<string, unknown>, id: string): Promise<TeamActionResult> {
    let c: ClickUpConfig;
    try { c = settings(raw); } catch (err) { return { ok: false, message: (err as Error).message }; }
    try {
      const user = await me(c);
      const now = await taskNow(c, id);
      const assignees = now.assignees ?? [];
      if (!assignees.some((u) => String(u.id) === String(user.id))) {
        return { ok: false, message: assignees.length ? `${id} is ${nameOf(assignees[0]!)}'s now, not yours.` : `${id} isn't assigned to anyone.` };
      }
      const back = stageOf(c, now.status) === 'progress' ? await statusIn(c, now, 'todo').catch(() => undefined) : undefined;
      await update(c, id, { assignees: { add: [], rem: [user.id] }, ...(back ? { status: back.status } : {}) });
      return { ok: true, message: `You released ${id}${back ? ` and moved it back to ${back.status}` : ''}. Anyone on the team can pick it now.` };
    } catch (err) {
      return actionFailure(err, `Couldn't release ${id}`);
    }
  }

  /**
   * Moves a task on in the flow, after checking it in ClickUp now: only an assignee (`by`) or its
   * creator may, and only from the stages in `from`. Says what happened, in the words of `done`.
   */
  async function step(
    raw: Record<string, unknown>, id: string, opts: {
      by: 'assignee' | 'reporter'; from: TeamStage[]; to: TeamStage; what: string;
      done: (to: string) => string; before?: (c: ClickUpConfig) => Promise<void>;
    },
  ): Promise<TeamActionResult> {
    let c: ClickUpConfig;
    try { c = settings(raw); } catch (err) { return { ok: false, message: (err as Error).message }; }
    try {
      const user = await me(c);
      const t = await taskNow(c, id);
      const isMe = (u: CuUser | null | undefined) => !!u && String(u.id) === String(user.id);
      if (opts.by === 'assignee' ? !(t.assignees ?? []).some(isMe) : !isMe(t.creator)) {
        return { ok: false, message: opts.by === 'assignee'
          ? `${id} isn't assigned to you${t.assignees?.length ? `: ${nameOf(t.assignees[0]!)} has it` : ''}.`
          : `Only ${t.creator ? nameOf(t.creator) : 'the person who filed it'} can ${opts.what} ${id}.` };
      }
      const now = stageOf(c, t.status);
      // Already there: nothing to do, except for a reopen, whose reason would be lost.
      if (now === opts.to && !opts.before) return { ok: true, message: `${id} is already ${t.status?.status ?? opts.to}.` };
      if (now && !opts.from.includes(now)) return { ok: false, message: `${id} is ${t.status?.status ?? now}, so it can't be ${PAST[opts.what] ?? opts.what} now.` };
      const to = await statusIn(c, t, opts.to);
      if (!to) {
        return { ok: false, message: opts.to === 'review'
          ? `${id}'s list has no ${c.reviewStatus ? `status ${c.reviewStatus}` : 'review status (such as "in review" or "QA")'}. Choose the review status in the site's ClickUp settings.`
          : `${id}'s list has no ${opts.to === 'done' ? 'done or closed' : 'in progress'} status.` };
      }
      await opts.before?.(c);
      await update(c, id, { status: to.status });
      return { ok: true, message: opts.done(to.status) };
    } catch (err) {
      return actionFailure(err, `Couldn't ${opts.what} ${id}`);
    }
  }

  const start = (raw: Record<string, unknown>, id: string) => step(raw, id, {
    by: 'assignee', from: ['todo'], to: 'progress', what: 'start', done: (to) => `${id} is ${to} now.`,
  });
  const review = (raw: Record<string, unknown>, id: string) => step(raw, id, {
    by: 'assignee', from: ['todo', 'progress'], to: 'review', what: 'review', done: (to) => `${id} is ${to} now: its reporter can check the fix.`,
  });
  const resolve = (raw: Record<string, unknown>, id: string) => step(raw, id, {
    by: 'reporter', from: ['todo', 'progress', 'review'], to: 'done', what: 'resolve', done: (to) => `${id} is ${to}.`,
  });
  // A screenshot of the page now goes on the task first, best effort, and the comment names it.
  const reopen = (raw: Record<string, unknown>, id: string, reason: string, screenshot?: string) => {
    let attached: string | null = null;
    let failed = false;
    return step(raw, id, {
      by: 'reporter', from: ['review'], to: 'progress', what: 'reopen',
      done: (to) => `${id} is back in ${to}, with your reason${attached ? ' and a screenshot' : ''} as a comment.${failed ? ' The screenshot couldn\'t be attached.' : ''}`,
      before: async (c) => {
        const shot = screenshot ? decodeDataUrl(screenshot) : null;
        if (shot) {
          const name = stampedName('not-fixed', shot.ext);
          if (await attach(c, id, { name, blob: new Blob([shot.bytes as BlobPart], { type: shot.type }) })) attached = name;
          else failed = true;
        }
        const text = reason.trim();
        await call(c, 'POST', `/task/${encodeURIComponent(id)}/comment`, {
          comment_text: `Not fixed: ${text || 'no reason given.'}${attached ? `\n\nScreenshot of the page now: ${attached} (attached).` : ''}`,
          notify_all: false,
        });
      },
    });
  };

  async function statuses(raw: Record<string, unknown>, id: string): Promise<TeamStatusList> {
    let c: ClickUpConfig;
    try { c = settings(raw); } catch (err) { return { ok: false, message: (err as Error).message }; }
    try {
      const t = await taskNow(c, id);
      const all = t.list?.id ? await listStatuses(c, t.list.id) : [];
      const current = t.status?.status ?? '';
      const options = all
        .filter((s) => s.status.toLowerCase() !== current.toLowerCase())
        .map((s) => { const stage = stageOf(c, s); return { id: s.status, name: s.status, ...(stage ? { stage } : {}) }; });
      return { ok: true, current, options };
    } catch (err) {
      return { ok: false, message: actionFailure(err, `Couldn't read ${id}'s statuses`).message };
    }
  }

  async function setStatus(raw: Record<string, unknown>, id: string, status: string): Promise<TeamActionResult> {
    let c: ClickUpConfig;
    try { c = settings(raw); } catch (err) { return { ok: false, message: (err as Error).message }; }
    try {
      const t = await update(c, id, { status });
      return { ok: true, message: `${id} is ${t.status?.status ?? status} now.` };
    } catch (err) {
      return actionFailure(err, `Couldn't move ${id}`);
    }
  }

  return {
    name: 'clickup',
    label: options.label ?? 'Send to ClickUp',
    schemaVersions: [1],
    twoWay: false,
    files: true,
    unfileCloses: true,
    configSchema: CLICKUP_CONFIG_SCHEMA,

    async configOptions(field: string, raw: Record<string, unknown>): Promise<ConfigOption[]> {
      const c = { ...options.config, ...raw } as ClickUpConfig;
      const byName = (a: ConfigOption, b: ConfigOption) => a.label.localeCompare(b.label);
      if (field === 'workspace') {
        const d = await call<{ teams?: Array<{ id: string; name: string }> }>(c, 'GET', '/team');
        return (d.teams ?? []).map((t) => ({ value: String(t.id), label: t.name })).sort(byName);
      }
      if (field === 'space') {
        if (!c.workspace) return [];
        const d = await call<{ spaces?: Array<{ id: string; name: string }> }>(c, 'GET', `/team/${encodeURIComponent(c.workspace)}/space?archived=false`);
        return (d.spaces ?? []).map((s) => ({ value: String(s.id), label: s.name })).sort(byName);
      }
      if (field === 'list') {
        if (!c.space) return [];
        const s = encodeURIComponent(c.space);
        // Lists sit in folders or straight in the space.
        const [folders, lists] = await Promise.all([
          call<{ folders?: Array<{ name: string; lists?: Array<{ id: string; name: string }> }> }>(c, 'GET', `/space/${s}/folder?archived=false`),
          call<{ lists?: Array<{ id: string; name: string }> }>(c, 'GET', `/space/${s}/list?archived=false`),
        ]);
        return [
          ...(lists.lists ?? []).map((l) => ({ value: String(l.id), label: l.name })),
          ...(folders.folders ?? []).flatMap((f) => (f.lists ?? []).map((l) => ({ value: String(l.id), label: `${f.name} › ${l.name}` }))),
        ].sort(byName);
      }
      if (field === 'assignee') {
        if (!c.list) return [];
        const d = await call<{ members?: CuUser[] }>(c, 'GET', `/list/${encodeURIComponent(c.list)}/member`);
        return (d.members ?? []).map((u) => ({ value: String(u.id), label: nameOf(u) })).sort(byName);
      }
      if (field === 'reviewStatus') {
        if (!c.list) return [];
        const d = await call<{ statuses?: CuStatus[] }>(c, 'GET', `/list/${encodeURIComponent(c.list)}`);
        return (d.statuses ?? []).filter((s) => s.type === 'custom').map((s) => ({ value: s.status, label: s.status }));
      }
      return [];
    },

    async checkConfig(raw: Record<string, unknown>): Promise<ConfigCheck> {
      const c = { ...options.config, ...raw } as ClickUpConfig;
      if (!c.token) return { ok: false, message: 'Fill in the API token first.' };
      try {
        const u = await call<{ user: CuUser }>(c, 'GET', '/user');
        return { ok: true, message: `Connected to ClickUp as ${nameOf(u.user)}.` };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    },

    async send(batch: Annotation[], ctx: HandlerContext): Promise<HandlerResult> {
      let c: ClickUpConfig;
      try { c = settings(ctx.config); } catch (err) { return failure(err, batch.length); }
      const results: AnnotationResult[] = [];
      const report = async (r: AnnotationResult) => { results.push(r); await ctx.onResult?.(r); };
      const fresh: Annotation[] = [];
      for (const a of batch) {
        // Already filed (e.g. a batch interrupted after creating the task): never a second one.
        const l = existing(a);
        if (l) await report({ id: a.id, ok: true, link: l.url, extensions: { [LINK_KEY]: l } });
        else fresh.push(a);
      }
      const groups = c.perBatch ? (fresh.length ? [fresh] : []) : fresh.map((a) => [a]);
      const keys: string[] = [];
      let filesFailed = 0;
      for (const group of groups) {
        const first = group[0]!;
        const chosen = first.extensions?.[ASSIGNEE_KEY] as ClickUpAssignee | undefined;
        const assignee = chosen ? chosen.id : c.assignee;
        let task: CuTask;
        try {
          task = await createTask(c, {
            name: group.length === 1 ? issueTitle(first) : batchTitle(group),
            markdown: descriptionFor(group),
            tags: [...new Set(group.flatMap((a) => issueLabels(c.tags, a.build?.env)))],
            ...(assignee ? { assignee } : {}),
            // The severity the tester confirmed, as the team maps it to ClickUp's 1 (urgent) to 4 (low).
            ...(clickupPriority(first) ? { priority: clickupPriority(first) } : {}),
          });
        } catch (err) {
          const f = failure(err, groups.length, keys.length);
          for (const a of groups.slice(groups.indexOf(group)).flat()) results.push({ id: a.id, ok: false, message: f.message! });
          return { ...f, results };
        }
        keys.push(task.id);
        // Attached after: a failed upload never blocks the task.
        for (const f of noteFiles(group)) if (!(await attach(c, task.id, f))) filesFailed++;
        const link: ClickUpLink = { id: task.id, url: taskUrl(task.id) };
        for (const a of group) await report({ id: a.id, ok: true, link: link.url, extensions: { [LINK_KEY]: link } });
      }
      const all = [...new Set(results.map((r) => (r.extensions?.[LINK_KEY] as ClickUpLink | undefined)?.id).filter((x): x is string => !!x))];
      const n = all.length;
      return {
        ok: true,
        links: [...new Set(results.map((r) => r.link).filter((l): l is string => !!l))],
        results,
        message: [`Filed ${n} task${n === 1 ? '' : 's'}: ${all.join(', ')}.`, filesFailed ? `${filesFailed === 1 ? 'A file' : `${filesFailed} files`} couldn't be attached.` : ''].filter(Boolean).join(' '),
      };
    },

    fileFlow,
    teamNotes,
    pick,
    release,
    start,
    review,
    resolve,
    reopen,
    statuses,
    setStatus,

    /** Rewrites the notes' tasks (name, description, priority) from the notes as they are now; the attachments stay. */
    async refile(batch: Annotation[], ctx: HandlerContext): Promise<HandlerResult> {
      let c: ClickUpConfig;
      try { c = settings(ctx.config); } catch (err) { return failure(err, batch.length); }
      const results: AnnotationResult[] = [];
      const updated: string[] = [];
      const errors: string[] = [];
      const byTask = new Map<string, { link: ClickUpLink; notes: Annotation[] }>();
      for (const a of batch) {
        const l = existing(a);
        if (!l) { results.push({ id: a.id, ok: false, message: 'This note has no ClickUp task yet.' }); continue; }
        byTask.set(l.id, { link: l, notes: [...(byTask.get(l.id)?.notes ?? []), a] });
      }
      for (const { link, notes } of byTask.values()) {
        const first = notes[0]!;
        const priority = clickupPriority(first);
        let message: string | undefined;
        try {
          await update(c, link.id, { name: notes.length === 1 ? issueTitle(first) : batchTitle(notes), markdown_content: descriptionFor(notes), ...(priority ? { priority } : {}) });
          updated.push(link.id);
        } catch (err) {
          const e = err instanceof ClickUpError ? err : new ClickUpError(0, err instanceof Error ? err.message : String(err));
          message = e.status === 404 ? `${link.id} is gone from ClickUp, or you can no longer see it.` : `Couldn't update ${link.id}: ${e.message}`;
          errors.push(message);
        }
        for (const a of notes) results.push({ id: a.id, ok: !message, ...(message ? { message } : { link: link.url }) });
      }
      const done = updated.length ? `Updated ${updated.join(', ')} in ClickUp.` : '';
      return { ok: errors.length === 0 && results.every((r) => r.ok), results, message: [done, ...errors].filter(Boolean).join(' ') || 'Nothing to update in ClickUp.' };
    },

    /** Closes the notes' tasks (the list's closed status). One already gone counts as done. */
    async unfile(batch: Annotation[], ctx: HandlerContext): Promise<HandlerResult> {
      let c: ClickUpConfig;
      try { c = settings(ctx.config); } catch (err) { return failure(err, batch.length); }
      const results: AnnotationResult[] = [];
      const closed: string[] = [];
      const errors: string[] = [];
      const byTask = new Map<string, { link: ClickUpLink; notes: Annotation[] }>();
      for (const a of batch) {
        const l = existing(a);
        if (!l) { results.push({ id: a.id, ok: true }); continue; }
        const hit = byTask.get(l.id) ?? { link: l, notes: [] };
        hit.notes.push(a);
        byTask.set(l.id, hit);
      }
      for (const { link, notes } of byTask.values()) {
        let message: string | undefined;
        try {
          const now = await taskNow(c, link.id);
          if (now.status?.type !== 'closed') {
            const all = now.list?.id ? await listStatuses(c, now.list.id) : [];
            const to = all.find((s) => s.type === 'closed') ?? all.find((s) => s.type === 'done');
            if (!to) throw new ClickUpError(0, 'its list has no closed status.');
            await update(c, link.id, { status: to.status });
          }
          closed.push(link.id);
        } catch (err) {
          const e = err instanceof ClickUpError ? err : new ClickUpError(0, String(err));
          if (e.status === 404) closed.push(link.id);
          else message = `Couldn't close ${link.id}: ${e.message}`;
        }
        if (message) errors.push(message);
        for (const a of notes) results.push({ id: a.id, ok: !message, ...(message ? { message } : {}) });
      }
      const done = closed.length ? `Closed ${closed.join(', ')} in ClickUp.` : '';
      return { ok: errors.length === 0, results, message: [done, ...errors].filter(Boolean).join(' ') || 'Nothing to close in ClickUp.' };
    },
  };
}
