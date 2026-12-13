import { describe, expect, it } from 'vitest';
import { toMarkdown, type Annotation, type AnnotationResult, type FlowIssue } from '@agentic-ui/core';
import { API, descriptionFor, linear, notesFromDescription, type LinearLink } from '../src/index.js';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const TEAM = '11111111-1111-1111-1111-111111111111';

function note(id: string, extra: Partial<Annotation> = {}): Annotation {
  return {
    schemaVersion: 1, id, createdAt: '2026-11-12T10:00:00.000Z', comment: 'Make this button full width on mobile', status: 'draft',
    page: { url: 'https://staging.example.com/orders', title: 'Orders', viewport: { width: 390, height: 844, dpr: 3 }, colorScheme: 'light' },
    target: { kind: 'element', elements: [{ selector: 'button', tag: 'button', rect: { x: 0, y: 0, width: 100, height: 30 }, anchors: { text: 'Apply' } }] },
    build: { env: 'staging' },
    screenshot: { dataUrl: PNG, rect: { x: 1, y: 2, width: 3, height: 4 } },
    ...extra,
  };
}

const CONFIG = { apiKey: 'lin_api_x', team: 'ENG' };
const ctx = (config: Record<string, unknown> = {}) => ({ toMarkdown, config: { ...CONFIG, ...config } });

interface Op { op: string; query: string; variables: any; headers: Record<string, string> }
type Answer = (v: any, n: number) => unknown;

const STATES = [
  { id: 's-todo', name: 'Todo', type: 'unstarted', position: 1 },
  { id: 's-back', name: 'Backlog', type: 'backlog', position: 0 },
  { id: 's-prog', name: 'In Progress', type: 'started', position: 2 },
  { id: 's-done', name: 'Done', type: 'completed', position: 3 },
  { id: 's-cxl', name: 'Canceled', type: 'canceled', position: 4 },
];

/**
 * A fake Linear: each GraphQL operation is named by its first field (issueCreate, teams…), and
 * answered from `ops`, then from defaults. Uploads to storage are recorded as PUTs.
 */
function fakeLinear(ops: Record<string, Answer> = {}) {
  const calls: Op[] = [];
  const puts: Array<{ url: string; headers: Record<string, string> }> = [];
  const counts = new Map<string, number>();
  let num = 11;
  let file = 0;
  const defaults: Record<string, Answer> = {
    teams: () => ({ teams: { nodes: [{ id: TEAM, name: 'Engineering', key: 'ENG' }] } }),
    viewer: () => ({ viewer: { id: 'u-me', name: 'Tess' }, organization: { name: 'Acme' } }),
    issueLabels: () => ({ issueLabels: { nodes: [] } }),
    issueLabelCreate: (v) => ({ issueLabelCreate: { success: true, issueLabel: { id: `l-${v.input.name}` } } }),
    fileUpload: (v) => ({ fileUpload: { success: true, uploadFile: { uploadUrl: `https://storage.googleapis.com/up/${++file}`, assetUrl: `https://uploads.linear.app/a/${file}/${v.filename}`, headers: [{ key: 'x-goog-meta', value: 'm' }] } } }),
    issueCreate: (v) => { const n = ++num; return { issueCreate: { success: true, issue: { id: `i-${n}`, identifier: `ENG-${n}`, url: `https://linear.app/acme/issue/ENG-${n}/title`, team: { id: v.input.teamId } } } }; },
    team: () => ({ team: { states: { nodes: STATES } } }),
    project: () => ({ project: { teams: { nodes: [{ id: TEAM }] } } }),
  };
  const fakeFetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    if (String(input) !== API) {
      puts.push({ url: String(input), headers: init.headers as Record<string, string> });
      return new Response(null, { status: 200 });
    }
    const { query, variables } = JSON.parse(String(init.body));
    const op = /\{\s*(\w+)/.exec(query.replace(/^\s*(query|mutation)[^{]*/, ''))![1]!;
    calls.push({ op, query, variables, headers: init.headers as Record<string, string> });
    const n = (counts.get(op) ?? 0) + 1;
    counts.set(op, n);
    const answer = (ops[op] ?? defaults[op])?.(variables, n);
    const body = answer instanceof Response ? null : answer === undefined ? { errors: [{ message: 'Entity not found', extensions: { code: 'ENTITY_NOT_FOUND' } }] } : (answer as { errors?: unknown }).errors ? answer : { data: answer };
    return answer instanceof Response ? answer : new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  return { calls, puts, fetch: fakeFetch };
}

describe('description', () => {
  it('puts the JSON under a heading Linear shows, readable for pins', () => {
    const d = descriptionFor([note('a')], ['![screenshot.png](https://uploads.linear.app/a/1/screenshot.png)']);
    expect(d).toContain('### Agent context (annotation.json)');
    expect(d).not.toContain('<details>');
    expect(d).toContain('![screenshot.png](https://uploads.linear.app/a/1/screenshot.png)');
    expect(notesFromDescription(d).map((a) => a.id)).toEqual(['a']);
  });
});

describe('sending', () => {
  it('resolves the team key, uploads the screenshot, creates labels and the issue', async () => {
    const ln = fakeLinear();
    const saved: AnnotationResult[] = [];
    const r = await linear({ fetch: ln.fetch }).send([note('a')], { ...ctx({ assignee: 'u-bo', project: 'p1' }), onResult: (x) => { saved.push(x); } });
    expect(r).toMatchObject({ ok: true, message: 'Filed 1 issue: ENG-12.' });
    expect(ln.calls.every((c) => c.headers.authorization === 'lin_api_x')).toBe(true);
    expect(ln.puts[0]).toMatchObject({ url: 'https://storage.googleapis.com/up/1', headers: { 'content-type': 'image/png', 'x-goog-meta': 'm' } });
    const create = ln.calls.find((c) => c.op === 'issueCreate')!.variables.input;
    expect(create).toMatchObject({ teamId: TEAM, labelIds: ['l-agentic-ui', 'l-staging'], assigneeId: 'u-bo', projectId: 'p1' });
    expect(create.description).toContain('![screenshot.png](https://uploads.linear.app/a/1/screenshot.png)');
    expect(saved[0]!.extensions!.linear as LinearLink).toEqual({ id: 'i-12', identifier: 'ENG-12', url: 'https://linear.app/acme/issue/ENG-12/title' });
  });

  it('reuses an existing label, drops a project from another team, and never files twice', async () => {
    const ln = fakeLinear({
      issueLabels: (v) => ({ issueLabels: { nodes: v.name === 'agentic-ui' ? [{ id: 'l-old', isGroup: false, team: null }] : [] } }),
      project: () => ({ project: { teams: { nodes: [{ id: 'other' }] } } }),
    });
    const filed = note('x', { extensions: { linear: { id: 'i-3', identifier: 'ENG-3', url: 'u' } } });
    const r = await linear({ fetch: ln.fetch }).send([filed, note('a')], ctx({ project: 'p1' }));
    expect(r.message).toBe('Filed 2 issues: ENG-3, ENG-12.');
    const input = ln.calls.find((c) => c.op === 'issueCreate')!.variables.input;
    expect(input.labelIds).toEqual(['l-old', 'l-staging']);
    expect(input.projectId).toBeUndefined();
  });

  it('files without the screenshot when the upload fails, and says so', async () => {
    const ln = fakeLinear({ fileUpload: () => ({ errors: [{ message: 'boom' }] }) });
    const r = await linear({ fetch: ln.fetch, retryDelayMs: 0 }).send([note('a')], ctx());
    expect(r.ok).toBe(true);
    expect(r.message).toContain('A screenshot couldn\'t be uploaded.');
  });

  it('points at the API key when Linear rejects it', async () => {
    const ln = fakeLinear({ teams: () => ({ errors: [{ message: 'Authentication required, not authenticated', extensions: { code: 'AUTHENTICATION_ERROR' } }] }) });
    const r = await linear({ fetch: ln.fetch, retryDelayMs: 0 }).send([note('a', { screenshot: undefined })], ctx());
    expect(r).toMatchObject({ ok: false, fix: 'settings', fields: ['apiKey'] });
  });
});

describe('team', () => {
  const issue = (n: number, extra: Record<string, unknown> = {}) => ({
    id: `i-${n}`, identifier: `ENG-${n}`, url: `https://linear.app/acme/issue/ENG-${n}`, description: descriptionFor([note(`n${n}`)]),
    state: { name: 'Todo', type: 'unstarted' }, assignee: null, creator: { id: 'u-ann', name: 'Ann' }, team: { id: TEAM }, ...extra,
  });

  it('lists free issues and the user\'s own from this site', async () => {
    const ln = fakeLinear({
      issues: () => ({ issues: { nodes: [issue(1), issue(2, { assignee: { id: 'u-bo', name: 'Bo' } }), issue(3, { assignee: { id: 'u-me', name: 'Tess' } })], pageInfo: { hasNextPage: false, endCursor: null } } }),
    });
    const notes = await linear({ fetch: ln.fetch }).teamNotes(CONFIG, 'https://staging.example.com');
    expect(notes.map((n) => n.key)).toEqual(['ENG-1', 'ENG-3']);
    expect(notes[1]).toMatchObject({ source: 'linear', status: 'Todo', yours: { assignee: true } });
    expect(ln.calls.find((c) => c.op === 'issues')!.variables).toMatchObject({ team: TEAM, label: 'agentic-ui' });
  });

  it('picks a free issue into In Progress, refuses a taken one, and releases it back to Todo', async () => {
    let now: Record<string, unknown> = issue(1);
    const ln = fakeLinear({
      issue: () => ({ issue: now }),
      issueUpdate: (v) => {
        if ('assigneeId' in v.input) now = { ...now, assignee: v.input.assigneeId ? { id: v.input.assigneeId, name: 'Tess' } : null };
        if (v.input.stateId) { const s = STATES.find((x) => x.id === v.input.stateId)!; now = { ...now, state: { name: s.name, type: s.type } }; }
        return { issueUpdate: { success: true } };
      },
    });
    const h = linear({ fetch: ln.fetch });
    expect(await h.pick(CONFIG, 'ENG-1')).toEqual({ ok: true, message: 'You picked ENG-1. It\'s In Progress now.' });
    expect(await h.release(CONFIG, 'ENG-1')).toEqual({ ok: true, message: 'You released ENG-1 and moved it back to Todo. Anyone on the team can pick it now.' });
    now = issue(1, { assignee: { id: 'u-bo', name: 'Bo' } });
    expect(await h.pick(CONFIG, 'ENG-1')).toMatchObject({ ok: false, message: 'Bo already picked ENG-1.' });
  });

  it('cancels issues when notes are deleted; a gone one counts as canceled', async () => {
    const ln = fakeLinear({
      issue: (v) => (v.id === 'i-4' ? { issue: issue(4) } : undefined),
      issueUpdate: () => ({ issueUpdate: { success: true } }),
    });
    const a = note('a', { extensions: { linear: { id: 'i-4', identifier: 'ENG-4', url: 'u' } } });
    const b = note('b', { extensions: { linear: { id: 'i-5', identifier: 'ENG-5', url: 'u' } } });
    const r = await linear({ fetch: ln.fetch }).unfile!([a, b], ctx());
    expect(r).toMatchObject({ ok: true, message: 'Canceled ENG-4, ENG-5 in Linear.' });
    expect(ln.calls.find((c) => c.op === 'issueUpdate')!.variables).toEqual({ id: 'i-4', input: { stateId: 's-cxl' } });
  });
});

describe('refile (Improve on a sent note)', () => {
  it('rewrites the issue with its priority and keeps the uploaded screenshot', async () => {
    const ln = fakeLinear({
      issue: () => ({ issue: { description: 'old\n\n![screenshot.png](https://uploads.linear.app/a/1/screenshot.png)' } }),
      issueUpdate: () => ({ issueUpdate: { success: true } }),
    });
    const a = note('a', { extensions: { linear: { id: 'i-4', identifier: 'ENG-4', url: 'https://linear.app/acme/issue/ENG-4' } }, report: { title: 'Filter button too narrow', actual: 'Wraps', trackers: { linear: '2' } } });
    const r = await linear({ fetch: ln.fetch }).refile!([a], ctx());
    expect(r).toMatchObject({ ok: true, message: 'Updated ENG-4 in Linear.' });
    const v = ln.calls.find((c) => c.op === 'issueUpdate')!.variables;
    expect(v.id).toBe('i-4');
    expect(v.input).toMatchObject({ title: 'Filter button too narrow', priority: 2 });
    expect(v.input.description).toContain('![screenshot.png](https://uploads.linear.app/a/1/screenshot.png)');
    expect(ln.puts).toHaveLength(0);
  });

  it('says so when the issue is gone', async () => {
    const ln = fakeLinear({ issue: () => ({ issue: null }) });
    const a = note('a', { extensions: { linear: { id: 'i-9', identifier: 'ENG-9', url: 'u' } } });
    const r = await linear({ fetch: ln.fetch }).refile!([a], ctx());
    expect(r).toMatchObject({ ok: false, message: 'ENG-9 is gone from Linear, or you can no longer see it.' });
  });
});

describe('flows', () => {
  it('uploads the video and files one issue linking it', async () => {
    const ln = fakeLinear();
    const f: FlowIssue = {
      title: '', description: 'The total goes blank', video: new Blob(['v'], { type: 'video/webm' }), fileName: 'flow.webm',
      page: { url: 'https://staging.example.com/cart', title: 'Cart' }, startedAt: '2026-11-12T10:00:00.000Z',
      size: { width: 1280, height: 720 }, steps: [], events: [],
    };
    const r = await linear({ fetch: ln.fetch }).fileFlow(f, CONFIG);
    expect(r).toMatchObject({ key: 'ENG-12', attached: true });
    const input = ln.calls.find((c) => c.op === 'issueCreate')!.variables.input;
    expect(input.title).toBe('Flow on /cart');
    expect(input.description).toContain('[▶ flow.webm](https://uploads.linear.app/a/1/flow.webm)');
    expect(input.description).toContain('[flow.json](https://uploads.linear.app/a/2/flow.json)');
  });
});
