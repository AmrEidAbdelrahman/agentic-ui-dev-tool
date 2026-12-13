import { describe, expect, it } from 'vitest';
import { toMarkdown, type Annotation, type AnnotationResult, type FlowIssue } from '@agentic-ui/core';
import { descriptionFor, gitLab, instanceBase, notesFromDescription, projectPath, type GitLabLink } from '../src/index.js';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function note(id: string, extra: Partial<Annotation> = {}): Annotation {
  return {
    schemaVersion: 1, id, createdAt: '2026-11-12T10:00:00.000Z', comment: 'Make this button full width on mobile', status: 'draft',
    page: { url: 'https://staging.example.com/orders', title: 'Orders', viewport: { width: 390, height: 844, dpr: 3 }, colorScheme: 'light' },
    target: {
      kind: 'element',
      elements: [{
        selector: 'button', tag: 'button', rect: { x: 0, y: 0, width: 100, height: 30 },
        anchors: { text: 'Ask @design about #1', testId: 'filter-apply' }, styles: { width: '100px' },
      }],
    },
    build: { env: 'staging' },
    screenshot: { dataUrl: PNG, rect: { x: 1, y: 2, width: 3, height: 4 } },
    ...extra,
  };
}

const CONFIG = { url: 'https://gitlab.acme.com', token: 'glpat-x', project: 'web/shop' };
const ctx = (config: Record<string, unknown> = {}) => ({ toMarkdown, config: { ...CONFIG, ...config } });
const P = '/api/v4/projects/web%2Fshop';

interface Call { method: string; url: string; path: string; headers: Record<string, string>; body: any }
type Reply = { status?: number; body?: unknown; headers?: Record<string, string> };

/** A fake GitLab: answers from `routes` keyed "METHOD /path" (query dropped); issues get iids from 12. */
function fakeGitLab(routes: Record<string, (c: Call, n: number) => Reply | undefined> = {}) {
  const calls: Call[] = [];
  const counts = new Map<string, number>();
  let iid = 11;
  let upload = 0;
  const fakeFetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const u = new URL(String(input));
    const form = init.body instanceof FormData;
    const c: Call = { method: init.method ?? 'GET', url: String(input), path: u.pathname, headers: init.headers as Record<string, string>, body: form ? init.body : init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    const key = `${c.method} ${c.path}`;
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    let res = routes[key]?.(c, n);
    if (!res && key === `POST ${P}/uploads`) {
      const f = (c.body as FormData).get('file') as File;
      const path = `/uploads/h${++upload}/${f.name}`;
      res = { status: 201, body: { url: path, markdown: `![${f.name}](${path})` } };
    }
    if (!res && key === `POST ${P}/issues`) {
      const num = ++iid;
      res = { status: 201, body: { iid: num, web_url: `https://gitlab.acme.com/web/shop/-/issues/${num}`, state: 'opened', labels: String(c.body.labels).split(','), assignees: (c.body.assignee_ids ?? []).map((id: number) => ({ id, username: `u${id}` })) } };
    }
    if (!res && key === 'GET /api/v4/user') res = { body: { id: 7, username: 'tess', name: 'Tess' } };
    res ??= { status: 404, body: { message: '404 Not Found' } };
    return new Response(res.body === undefined ? null : JSON.stringify(res.body), { status: res.status ?? 200, headers: res.headers ?? {} });
  }) as typeof fetch;
  return { calls, fetch: fakeFetch };
}

describe('settings', () => {
  it('reads instance URLs and project paths', () => {
    expect(instanceBase('https://gitlab.com/acme/shop/-/issues')).toBe('https://gitlab.com');
    expect(instanceBase('https://acme.com/gitlab/')).toBe('https://acme.com/gitlab');
    expect(projectPath('https://gitlab.com/acme/web/shop/-/issues/3')).toBe('acme/web/shop');
    expect(projectPath('https://acme.com/gitlab/web/shop', 'https://acme.com/gitlab')).toBe('web/shop');
    expect(() => projectPath('shop')).toThrow(/isn't a project/);
  });
});

describe('description', () => {
  it('shows the screenshot, keeps page text in code and the JSON readable for pins', () => {
    const d = descriptionFor([note('a')], ['![screenshot.png](/uploads/h1/screenshot.png)']);
    expect(d).toContain('![screenshot.png](/uploads/h1/screenshot.png)');
    expect(d).toContain('<summary>Agent context (annotation.json)</summary>');
    expect(d.replace(/(`+)[\s\S]*?\1/g, '')).not.toMatch(/@design|#1\b/);
    expect(notesFromDescription(d).map((a) => a.id)).toEqual(['a']);
  });
});

describe('sending', () => {
  it('uploads the screenshot, then creates one issue per note with labels and the assignee, without cookies', async () => {
    const gl = fakeGitLab();
    const saved: AnnotationResult[] = [];
    const r = await gitLab({ fetch: gl.fetch }).send([note('a'), note('b')], { ...ctx({ assignee: '9' }), onResult: (x) => { saved.push(x); } });
    expect(r.ok).toBe(true);
    expect(r.message).toBe('Filed 2 issues: #12, #13.');
    const creates = gl.calls.filter((c) => c.method === 'POST' && c.path === `${P}/issues`);
    expect(creates).toHaveLength(2);
    expect(creates[0]!.body).toMatchObject({ labels: 'agentic-ui,staging', assignee_ids: [9] });
    expect(creates[0]!.body.description).toContain('![screenshot.png](/uploads/h1/screenshot.png)');
    expect(gl.calls.every((c) => c.headers['private-token'] === 'glpat-x')).toBe(true);
    expect(gl.calls[0]!.url.startsWith('https://gitlab.acme.com/api/v4/')).toBe(true);
    expect((saved[0]!.extensions!.gitlab as GitLabLink)).toEqual({ project: 'web/shop', iid: 12, url: 'https://gitlab.acme.com/web/shop/-/issues/12' });
  });

  it('never files a note twice, and the note\'s assignee wins', async () => {
    const gl = fakeGitLab();
    const filed = note('a', { extensions: { gitlab: { project: 'web/shop', iid: 3, url: 'u' } } });
    const r = await gitLab({ fetch: gl.fetch }).send([filed, note('b', { extensions: { gitlabAssignee: { id: '' } } })], ctx({ assignee: '9' }));
    expect(r.message).toBe('Filed 2 issues: #3, #12.');
    expect(gl.calls.find((c) => c.path === `${P}/issues`)!.body.assignee_ids).toBeUndefined();
  });

  it('files the issue when the screenshot upload fails, and says so', async () => {
    const gl = fakeGitLab({ [`POST ${P}/uploads`]: () => ({ status: 403, body: { message: '403 Forbidden' } }) });
    const r = await gitLab({ fetch: gl.fetch, retryDelayMs: 0 }).send([note('a')], ctx());
    expect(r.ok).toBe(true);
    expect(r.message).toContain('A screenshot couldn\'t be uploaded.');
    expect(gl.calls.find((c) => c.path === `${P}/issues`)!.body.description).toContain('The screenshot couldn\'t be uploaded.');
  });

  it('warns when GitLab drops labels and the assignee', async () => {
    const gl = fakeGitLab({ [`POST ${P}/issues`]: () => ({ status: 201, body: { iid: 5, web_url: 'u5', state: 'opened', labels: [], assignees: [] } }) });
    const r = await gitLab({ fetch: gl.fetch }).send([note('a')], ctx({ assignee: '9' }));
    expect(r.message).toContain('won\'t show as team pins');
    expect(r.message).toContain('didn\'t assign');
  });

  it('points at the token and the project on 401 and 404', async () => {
    const bad = await gitLab({ fetch: fakeGitLab({ [`POST ${P}/uploads`]: () => ({ status: 401 }), [`POST ${P}/issues`]: () => ({ status: 401, body: { message: '401 Unauthorized' } }) }).fetch, retryDelayMs: 0 }).send([note('a')], ctx());
    expect(bad).toMatchObject({ ok: false, fix: 'settings', fields: ['token'] });
    const gone = await gitLab({ fetch: fakeGitLab({ [`POST ${P}/uploads`]: () => ({ status: 404 }), [`POST ${P}/issues`]: () => ({ status: 404, body: { message: '404 Project Not Found' } }) }).fetch, retryDelayMs: 0 }).send([note('a')], ctx());
    expect(gone).toMatchObject({ ok: false, fields: ['project'] });
  });
});

describe('team', () => {
  const issue = (iid: number, extra: Record<string, unknown> = {}) => ({
    iid, web_url: `https://gitlab.acme.com/web/shop/-/issues/${iid}`, state: 'opened', description: descriptionFor([note(`n${iid}`)]),
    author: { id: 8, username: 'ann', name: 'Ann' }, assignees: [], labels: ['agentic-ui'], ...extra,
  });

  it('lists free issues and the user\'s own from this site', async () => {
    const gl = fakeGitLab({
      [`GET ${P}/issues`]: () => ({ body: [issue(1), issue(2, { assignees: [{ id: 9, username: 'bo' }] }), issue(3, { assignees: [{ id: 7, username: 'tess' }] })] }),
    });
    const notes = await gitLab({ fetch: gl.fetch }).teamNotes(CONFIG, 'https://staging.example.com');
    expect(notes.map((n) => n.key)).toEqual(['#1', '#3']);
    expect(notes[1]).toMatchObject({ source: 'gitlab', yours: { assignee: true, reporter: false } });
    expect(gl.calls.find((c) => c.path === `${P}/issues`)!.url).toContain('labels=agentic-ui');
    expect(await gitLab({ fetch: gl.fetch }).teamNotes(CONFIG, 'https://other.example.com')).toEqual([]);
  });

  it('picks a free issue, refuses a taken one, and releases', async () => {
    let assignees: Array<{ id: number; username: string }> = [];
    const gl = fakeGitLab({
      [`GET ${P}/issues/1`]: () => ({ body: issue(1, { assignees }) }),
      [`PUT ${P}/issues/1`]: (c) => { assignees = (c.body.assignee_ids as number[]).filter(Boolean).map((id) => ({ id, username: `u${id}` })); return { body: issue(1, { assignees }) }; },
    });
    const h = gitLab({ fetch: gl.fetch });
    expect(await h.pick(CONFIG, 1)).toMatchObject({ ok: true });
    expect(assignees.map((a) => a.id)).toEqual([7]);
    expect(await h.release(CONFIG, 1)).toMatchObject({ ok: true });
    expect(assignees).toEqual([]);
    assignees = [{ id: 9, username: 'bo' }];
    expect(await h.pick(CONFIG, 1)).toMatchObject({ ok: false, message: '@bo already picked #1.' });
  });

  it('notices a pick overwritten at the same moment', async () => {
    let reads = 0;
    const gl = fakeGitLab({
      [`GET ${P}/issues/1`]: () => ({ body: issue(1, { assignees: reads++ ? [{ id: 9, username: 'bo', name: 'Bo' }] : [] }) }),
      [`PUT ${P}/issues/1`]: () => ({ body: issue(1) }),
    });
    expect(await gitLab({ fetch: gl.fetch }).pick(CONFIG, 1)).toMatchObject({ ok: false, message: 'Bo picked #1 at the same moment.' });
  });

  it('closes issues when notes are deleted; a gone one counts as closed', async () => {
    const gl = fakeGitLab({ [`PUT ${P}/issues/4`]: () => ({ body: issue(4) }) });
    const a = note('a', { extensions: { gitlab: { project: 'web/shop', iid: 4, url: 'u' } } });
    const b = note('b', { extensions: { gitlab: { project: 'web/shop', iid: 5, url: 'u' } } });
    const r = await gitLab({ fetch: gl.fetch }).unfile!([a, b], ctx());
    expect(r).toMatchObject({ ok: true, message: 'Closed 2 issues (#4, #5) in GitLab.' });
    expect(gl.calls.find((c) => c.method === 'PUT')!.body).toEqual({ state_event: 'close' });
  });
});

describe('refile (Improve on a sent note)', () => {
  it('rewrites the issue, keeps its uploaded screenshot, and swaps the severity label', async () => {
    const now = { iid: 4, web_url: 'u', state: 'opened', description: 'old text\n\n![screenshot.png](/uploads/h9/screenshot.png)\n\n```json\n{"x":"![no](/not-this.png)"}\n```' };
    const gl = fakeGitLab({ [`GET ${P}/issues/4`]: () => ({ body: now }), [`PUT ${P}/issues/4`]: () => ({ body: now }) });
    const a = note('a', { extensions: { gitlab: { project: 'web/shop', iid: 4, url: 'u' } }, report: { title: 'Filter button too narrow', expected: 'Full width', trackers: { gitlab: 'severity::high' } } });
    const r = await gitLab({ fetch: gl.fetch }).refile!([a], ctx(), { a: { trackers: { gitlab: 'severity::low' } } });
    expect(r).toMatchObject({ ok: true, message: 'Updated #4 in GitLab.' });
    const put = gl.calls.find((c) => c.method === 'PUT')!.body;
    expect(put.title).toBe('Filter button too narrow');
    expect(put.description).toContain('![screenshot.png](/uploads/h9/screenshot.png)');
    expect(put.description).not.toContain('/not-this.png)\n');
    expect(put.description).toContain('Full width');
    expect(put).toMatchObject({ add_labels: 'severity::high', remove_labels: 'severity::low' });
    // Nothing uploaded again.
    expect(gl.calls.some((c) => c.path.endsWith('/uploads'))).toBe(false);
  });
});

describe('flows', () => {
  const flow = (video: Blob): FlowIssue => ({
    title: 'Checkout breaks', description: 'The total goes blank', video, fileName: 'flow.webm',
    page: { url: 'https://staging.example.com/cart', title: 'Cart' }, startedAt: '2026-11-12T10:00:00.000Z', durationMs: 12_000,
    size: { width: 1280, height: 720 }, env: 'staging', steps: [{ ...note('s1'), flow: { id: 'f', step: 1, t: 2000 } }], events: [],
  });

  it('uploads the video, step screenshots and flow.json, then files one issue', async () => {
    const gl = fakeGitLab();
    const r = await gitLab({ fetch: gl.fetch }).fileFlow(flow(new Blob(['v'], { type: 'video/webm' })), CONFIG);
    expect(r).toMatchObject({ key: '#12', attached: true });
    const d = gl.calls.find((c) => c.path === `${P}/issues`)!.body.description as string;
    expect(d).toContain('![flow.webm](/uploads/h1/flow.webm)');
    expect(d).toContain('![step-1.png]');
    expect(d).toContain('[flow.json](/uploads/h3/flow.json)');
    expect(d).toContain('### Steps');
  });

  it('still files the issue when the video can\'t be uploaded', async () => {
    const gl = fakeGitLab({ [`POST ${P}/uploads`]: () => ({ status: 413 }) });
    const r = await gitLab({ fetch: gl.fetch, retryDelayMs: 0 }).fileFlow(flow(new Blob(['v'])), CONFIG);
    expect(r).toMatchObject({ key: '#12', attached: false });
  });
});
