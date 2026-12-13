import { describe, expect, it } from 'vitest';
import { toMarkdown, type Annotation, type FlowIssue } from '@agentic-ui/core';
import { API, clickup, descriptionFor, notesFromDescription, stageOf, taskUrl, type ClickUpLink } from '../src/index.js';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function note(id: string, extra: Partial<Annotation> = {}): Annotation {
  return {
    schemaVersion: 1, id, createdAt: '2026-12-02T10:00:00.000Z', comment: 'Make this button full width on mobile', status: 'draft',
    page: { url: 'https://staging.example.com/orders', title: 'Orders', viewport: { width: 390, height: 844, dpr: 3 }, colorScheme: 'light' },
    target: { kind: 'element', elements: [{ selector: 'button', tag: 'button', rect: { x: 0, y: 0, width: 100, height: 30 }, anchors: { text: 'Apply' } }] },
    build: { env: 'staging' },
    screenshot: { dataUrl: PNG, rect: { x: 1, y: 2, width: 3, height: 4 } },
    ...extra,
  };
}

const CONFIG = { token: 'pk_secret', list: 'L1' };
const ctx = (config: Record<string, unknown> = {}) => ({ toMarkdown, config: { ...CONFIG, ...config } });

const STATUSES = [
  { status: 'to do', type: 'open', orderindex: 0 },
  { status: 'in progress', type: 'custom', orderindex: 1 },
  { status: 'in review', type: 'custom', orderindex: 2 },
  { status: 'complete', type: 'done', orderindex: 3 },
  { status: 'closed', type: 'closed', orderindex: 4 },
];
const TESS = { id: 1, username: 'Tess' };
const ADA = { id: 2, username: 'Ada' };

interface Task { id: string; name: string; markdown_description: string; status: { status: string; type: string }; assignees: Array<{ id: number; username: string }>; creator: { id: number; username: string }; list: { id: string }; tags: string[]; priority?: number; comments: string[]; files: string[] }

/** A fake ClickUp REST API over a map of tasks; the token's user is Tess. */
function fakeClickUp(opts: { raceWith?: typeof ADA; status?: (path: string) => number | undefined } = {}) {
  const tasks = new Map<string, Task>();
  const calls: Array<{ method: string; path: string; body: any; headers: Record<string, string> }> = [];
  let n = 100;
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const view = (t: Task) => ({ ...t, status: { ...t.status }, url: `https://app.clickup.com/t/${t.id}` });
  const fakeFetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    expect(url.origin + '/api/v2').toBe(API);
    const path = url.pathname.replace('/api/v2', '');
    const method = init.method ?? 'GET';
    const body = init.body instanceof FormData ? init.body : init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: path + url.search, body, headers: init.headers as Record<string, string> });
    const forced = opts.status?.(path);
    if (forced) return json(forced, { err: 'Token invalid', ECODE: 'OAUTH_025' });
    let m: RegExpExecArray | null;
    if (path === '/user') return json(200, { user: TESS });
    if (path === '/team') return json(200, { teams: [{ id: 'W1', name: 'Acme' }] });
    if (path === '/space/S1/folder') return json(200, { folders: [{ name: 'Web', lists: [{ id: 'L2', name: 'Bugs' }] }] });
    if (path === '/space/S1/list') return json(200, { lists: [{ id: 'L1', name: 'Inbox' }] });
    if (path === '/list/L1/member') return json(200, { members: [TESS, ADA] });
    if (path === '/list/L1') return json(200, { id: 'L1', statuses: STATUSES });
    if (path === '/list/L1/task' && method === 'POST') {
      const id = `86x${++n}`;
      const t: Task = { id, name: body.name, markdown_description: body.markdown_content, status: { status: 'to do', type: 'open' }, assignees: [TESS, ADA].filter((u) => (body.assignees ?? []).includes(u.id)), creator: TESS, list: { id: 'L1' }, tags: body.tags, priority: body.priority, comments: [], files: [] };
      tasks.set(id, t);
      return json(200, view(t));
    }
    if (path === '/list/L1/task') return json(200, { tasks: [...tasks.values()].filter((t) => t.status.type !== 'closed').map(view), last_page: true });
    if ((m = /^\/task\/([^/]+)$/.exec(path))) {
      const t = tasks.get(m[1]!);
      if (!t) return json(404, { err: 'Task not found', ECODE: 'ITEM_013' });
      if (method === 'PUT') {
        if (body.status) { const s = STATUSES.find((x) => x.status === body.status)!; t.status = { status: s.status, type: s.type }; }
        if (body.assignees) {
          t.assignees = t.assignees.filter((u) => !body.assignees.rem.includes(u.id));
          for (const id of body.assignees.add) t.assignees.push([TESS, ADA].find((u) => u.id === id)!);
          // Someone else assigned themselves at the same moment.
          if (opts.raceWith && body.assignees.add.length) t.assignees.unshift(opts.raceWith);
        }
        if (body.name) t.name = body.name;
        if (body.markdown_content) t.markdown_description = body.markdown_content;
        if (body.priority) t.priority = body.priority;
      }
      return json(200, view(t));
    }
    if ((m = /^\/task\/([^/]+)\/attachment$/.exec(path))) {
      tasks.get(m[1]!)?.files.push(((body as FormData).get('attachment') as File).name);
      return json(200, { id: 'a1', url: 'https://t.clickup-attachments.com/a1' });
    }
    if ((m = /^\/task\/([^/]+)\/comment$/.exec(path))) {
      tasks.get(m[1]!)!.comments.push(body.comment_text);
      return json(200, { id: 'c1' });
    }
    return json(404, { err: `unknown ${method} ${path}` });
  }) as typeof fetch;
  return { tasks, calls, fetch: fakeFetch };
}

describe('ClickUp handler', () => {
  it('files one task per note with tags, assignee and priority, then attaches the screenshot and JSON', async () => {
    const cu = fakeClickUp();
    const h = clickup({ fetch: cu.fetch });
    const a = note('n1', { report: { trackers: { clickup: '2' } } as Annotation['report'] });
    const r = await h.send([a, note('n2')], ctx({ assignee: '2' }));
    expect(r.ok).toBe(true);
    expect(r.message).toBe('Filed 2 tasks: 86x101, 86x102.');
    const create = cu.calls.find((c) => c.method === 'POST' && c.path === '/list/L1/task')!;
    expect(create.headers.authorization).toBe('pk_secret');
    expect(create.body).toMatchObject({ name: expect.stringContaining('Apply'), tags: ['agentic-ui', 'staging'], assignees: [2], priority: 2 });
    expect(create.body.markdown_content).toContain('### Agent context (annotation.json)');
    expect(cu.tasks.get('86x101')!.files).toEqual(['screenshot.png', 'annotation.json']);
    const link = r.results![0]!.extensions!.clickup as ClickUpLink;
    expect(link).toEqual({ id: '86x101', url: taskUrl('86x101') });
    // The JSON reads back for teammates' pins.
    expect(notesFromDescription(cu.tasks.get('86x101')!.markdown_description)[0]!.id).toBe('n1');
  });

  it('never files a note twice, and one task per batch when asked', async () => {
    const cu = fakeClickUp();
    const h = clickup({ fetch: cu.fetch });
    const filed = note('old', { extensions: { clickup: { id: '86x9', url: taskUrl('86x9') } } });
    const r = await h.send([filed, note('a'), note('b')], ctx({ perBatch: true }));
    expect(r.message).toBe('Filed 2 tasks: 86x9, 86x101.');
    expect(cu.calls.filter((c) => c.method === 'POST' && c.path === '/list/L1/task')).toHaveLength(1);
    expect(cu.tasks.get('86x101')!.files).toEqual(['screenshot-1.png', 'screenshot-2.png', 'annotation.json']);
  });

  it('says a rejected token is a settings problem', async () => {
    const cu = fakeClickUp({ status: (p) => (p === '/list/L1/task' ? 401 : undefined) });
    const r = await clickup({ fetch: cu.fetch }).send([note('x')], ctx());
    expect(r).toMatchObject({ ok: false, fix: 'settings', fields: ['token'] });
    expect(r.message).toContain('ClickUp rejected the API token');
  });

  it('lists lists in folders and straight in the space, and the list\'s custom statuses for review', async () => {
    const h = clickup({ fetch: fakeClickUp().fetch });
    expect(await h.configOptions!('list', { ...CONFIG, space: 'S1' })).toEqual([{ value: 'L1', label: 'Inbox' }, { value: 'L2', label: 'Web › Bugs' }]);
    expect((await h.configOptions!('reviewStatus', CONFIG)).map((o) => o.value)).toEqual(['in progress', 'in review']);
    expect(await h.checkConfig!(CONFIG)).toEqual({ ok: true, message: 'Connected to ClickUp as Tess.' });
  });

  it('maps status types to flow stages', () => {
    expect(stageOf({}, { status: 'to do', type: 'open' })).toBe('todo');
    expect(stageOf({}, { status: 'in progress', type: 'custom' })).toBe('progress');
    expect(stageOf({}, { status: 'QA', type: 'custom' })).toBe('review');
    expect(stageOf({ reviewStatus: 'shipped' }, { status: 'Shipped', type: 'custom' })).toBe('review');
    expect(stageOf({}, { status: 'complete', type: 'done' })).toBe('done');
  });

  it('shows free tasks and the user\'s own as team notes, with their stage', async () => {
    const cu = fakeClickUp();
    const h = clickup({ fetch: cu.fetch });
    await h.send([note('free'), note('ada'), note('elsewhere', { page: { ...note('x').page, url: 'https://other.example.com/' } })], ctx());
    cu.tasks.get('86x102')!.assignees = [ADA];
    cu.tasks.get('86x102')!.creator = ADA;
    const team = await h.teamNotes(CONFIG, 'https://staging.example.com');
    expect(team.map((t) => t.key)).toEqual(['86x101']);
    expect(team[0]).toMatchObject({ source: 'clickup', stage: 'todo', assignee: null, reporter: { id: '1', name: 'Tess' }, yours: { assignee: false, reporter: true } });
    const list = cu.calls.find((c) => c.path.startsWith('/list/L1/task?'))!.path;
    expect(list).toContain('tags%5B%5D=agentic-ui');
    expect(list).toContain('include_markdown_description=true');
  });

  it('picks a free task, gives it back to whoever assigned themselves at the same moment, and releases one', async () => {
    const cu = fakeClickUp();
    const h = clickup({ fetch: cu.fetch });
    await h.send([note('a'), note('b')], ctx());
    expect(await h.pick(CONFIG, '86x101')).toEqual({ ok: true, message: 'You picked 86x101.' });
    expect(cu.tasks.get('86x101')!.assignees).toEqual([TESS]);
    expect((await h.pick(CONFIG, '86x101')).ok).toBe(true);

    cu.tasks.get('86x101')!.status = { status: 'in progress', type: 'custom' };
    expect(await h.release(CONFIG, '86x101')).toEqual({ ok: true, message: 'You released 86x101 and moved it back to to do. Anyone on the team can pick it now.' });
    expect(cu.tasks.get('86x101')!.assignees).toEqual([]);

    const racing = fakeClickUp({ raceWith: ADA });
    const h2 = clickup({ fetch: racing.fetch });
    await h2.send([note('c')], ctx());
    expect(await h2.pick(CONFIG, '86x101')).toEqual({ ok: false, message: 'Ada picked 86x101 at the same moment.' });
    expect(racing.tasks.get('86x101')!.assignees).toEqual([ADA]);
  });

  it('moves a task through the review flow: start, deployed, not fixed with a reason and screenshot, fixed', async () => {
    const cu = fakeClickUp();
    const h = clickup({ fetch: cu.fetch });
    await h.send([note('a')], ctx({ assignee: '1' }));
    const t = cu.tasks.get('86x101')!;
    expect(await h.start(CONFIG, t.id)).toEqual({ ok: true, message: '86x101 is in progress now.' });
    expect(await h.review(CONFIG, t.id)).toEqual({ ok: true, message: '86x101 is in review now: its reporter can check the fix.' });
    expect(await h.reopen(CONFIG, t.id, 'Still cut off', PNG)).toEqual({ ok: true, message: '86x101 is back in in progress, with your reason and a screenshot as a comment.' });
    expect(t.comments[0]).toMatch(/^Not fixed: Still cut off\n\nScreenshot of the page now: not-fixed-\d{4}-\d{2}-\d{2}-\d{4}\.png \(attached\)\.$/);
    expect(t.files.at(-1)).toMatch(/^not-fixed-/);
    expect(await h.resolve(CONFIG, t.id)).toEqual({ ok: true, message: '86x101 is complete.' });
    // Only the reporter resolves, only the assignee marks deployed.
    t.creator = ADA;
    t.status = { status: 'in review', type: 'custom' };
    expect((await h.resolve(CONFIG, t.id)).message).toBe('Only Ada can resolve 86x101.');
    t.assignees = [ADA];
    expect((await h.review(CONFIG, t.id)).message).toBe('86x101 isn\'t assigned to you: Ada has it.');
  });

  it('lists the other statuses for Change status, and moves to one', async () => {
    const cu = fakeClickUp();
    const h = clickup({ fetch: cu.fetch });
    await h.send([note('a')], ctx());
    const s = await h.statuses(CONFIG, '86x101');
    expect(s).toMatchObject({ ok: true, current: 'to do' });
    expect(s.ok && s.options.map((o) => `${o.name}:${o.stage}`)).toEqual(['in progress:progress', 'in review:review', 'complete:done', 'closed:done']);
    expect(await h.setStatus(CONFIG, '86x101', 'in review')).toEqual({ ok: true, message: '86x101 is in review now.' });
  });

  it('rewrites a sent note\'s task, and closes it when the note is deleted', async () => {
    const cu = fakeClickUp();
    const h = clickup({ fetch: cu.fetch });
    const r = await h.send([note('a')], ctx());
    const sent = { ...note('a', { comment: 'Better words' }), extensions: r.results![0]!.extensions };
    expect((await h.refile!([sent], ctx())).message).toBe('Updated 86x101 in ClickUp.');
    expect(cu.tasks.get('86x101')!.markdown_description).toContain('Better words');
    expect((await h.unfile!([sent], ctx())).message).toBe('Closed 86x101 in ClickUp.');
    expect(cu.tasks.get('86x101')!.status.type).toBe('closed');
    // Gone already: counts as closed.
    cu.tasks.delete('86x101');
    expect((await h.unfile!([sent], ctx())).ok).toBe(true);
  });

  it('files a flow as one task with the video and step files attached', async () => {
    const cu = fakeClickUp();
    const flow: FlowIssue = {
      title: 'Checkout breaks', description: 'Pay does nothing', video: new Blob(['v'], { type: 'video/mp4' }), fileName: 'flow-2026-12-02.mp4',
      page: { url: 'https://staging.example.com/cart', title: 'Cart' }, startedAt: '2026-12-02T10:00:00.000Z', size: { width: 1280, height: 720 }, env: 'staging',
      steps: [note('s1', { flow: { id: 'f1', step: 1 } } as Partial<Annotation>)],
    };
    const r = await clickup({ fetch: cu.fetch }).fileFlow(flow, CONFIG);
    expect(r).toEqual({ key: '86x101', url: taskUrl('86x101'), attached: true, message: 'Filed 86x101 with the video.' });
    expect(cu.tasks.get('86x101')!.files).toEqual(['step-1.png', 'flow.json', 'flow-2026-12-02.mp4']);
    expect(cu.tasks.get('86x101')!.tags).toEqual(['agentic-ui', 'staging']);
  });

  it('keeps the JSON under a heading so pins can read it back', () => {
    const d = descriptionFor([note('a')]);
    expect(d).toContain('### Agent context (annotation.json)');
    expect(notesFromDescription(d).map((a) => a.id)).toEqual(['a']);
  });
});
