import { describe, expect, it } from 'vitest';
import { toMarkdown, type Annotation, type AnnotationResult } from '@agentic-ui/core';
import { BODY_MAX, bodyFor, code, gitHub, notesFromBody, type GitHubLink } from '../src/index.js';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function note(id: string, extra: Partial<Annotation> = {}): Annotation {
  return {
    schemaVersion: 1, id, createdAt: '2026-11-12T10:00:00.000Z', comment: 'Make this button full width on mobile', status: 'draft',
    page: { url: 'https://staging.example.com/orders', title: 'Orders', viewport: { width: 390, height: 844, dpr: 3 }, colorScheme: 'light' },
    target: {
      kind: 'element',
      elements: [{
        selector: 'button[data-testid="filter-apply"]', tag: 'button', rect: { x: 0, y: 0, width: 100, height: 30 },
        anchors: { text: 'Ask @acme/design about acme/shop#1 `now`', testId: 'filter-apply' }, styles: { width: '100px' },
      }],
    },
    build: { env: 'staging' },
    screenshot: { dataUrl: PNG, rect: { x: 1, y: 2, width: 3, height: 4 } },
    ...extra,
  };
}

const CONFIG = { token: 'github_pat_x', repo: 'acme/shop' };
const ctx = (config: Record<string, unknown> = {}) => ({ toMarkdown, config: { ...CONFIG, ...config } });

interface Call { method: string; path: string; headers: Record<string, string>; body: any; credentials?: RequestCredentials }
type Reply = { status?: number; body?: unknown; headers?: Record<string, string> };

/** A fake GitHub: answers from `routes` keyed "METHOD /path" (query dropped); issues get numbers from 12. */
function fakeGitHub(routes: Record<string, (c: Call, n: number) => Reply | undefined> = {}) {
  const calls: Call[] = [];
  const counts = new Map<string, number>();
  let issue = 11;
  const fakeFetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const u = new URL(String(input));
    const c: Call = { method: init.method ?? 'GET', path: u.pathname, headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : undefined, credentials: init.credentials };
    calls.push(c);
    const key = `${c.method} ${c.path}`;
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    let res = routes[key]?.(c, n);
    if (!res && key === 'POST /repos/acme/shop/issues') {
      const num = ++issue;
      res = { status: 201, body: { number: num, html_url: `https://github.com/acme/shop/issues/${num}`, state: 'open', labels: (c.body.labels as string[]).map((name) => ({ name })), assignees: (c.body.assignees ?? []).map((login: string) => ({ login })) } };
    }
    if (!res && key === 'GET /user') res = { body: { login: 'tess' } };
    res ??= { status: 404, body: { message: 'Not Found' } };
    return new Response(res.body === undefined ? null : JSON.stringify(res.body), { status: res.status ?? 200, headers: res.headers ?? {} });
  }) as typeof fetch;
  return { calls, fetch: fakeFetch };
}

describe('issue body', () => {
  it('keeps page text in code, so it never mentions people or links issues', () => {
    const b = bodyFor([note('a')]);
    expect(b.startsWith('Make this button full width on mobile\n\n- **Page:** `https://staging.example.com/orders (390x844)`')).toBe(true);
    expect(b).toContain('- **Search for:** ``data-testid="filter-apply", text "Ask @acme/design about acme/shop#1 `now`"``');
    expect(b).toContain('<summary>Agent context (annotation.json)</summary>');
    expect(b).toContain("No screenshot: GitHub's API can't attach images to issues.");
    // Outside code there's no bare mention or reference.
    const prose = b.replace(/(`+)[\s\S]*?\1/g, '');
    expect(prose).not.toMatch(/@acme|#1\b/);
    expect(notesFromBody(b).map((a) => a.id)).toEqual(['a']);
    expect(notesFromBody(bodyFor([note('a'), note('b')])).map((a) => a.id)).toEqual(['a', 'b']);
    expect(code('a`b')).toBe('``a`b``');
  });

  it('shrinks the JSON to fit GitHub\'s limit, keeping what a pin needs', () => {
    const big = note('a', { details: { console: [{ level: 'error', message: 'x'.repeat(BODY_MAX), t: 0 }] } as Annotation['details'] });
    const b = bodyFor([big]);
    expect(b.length).toBeLessThanOrEqual(BODY_MAX);
    expect(notesFromBody(b).map((a) => a.id)).toEqual(['a']);
  });
});

describe('sending', () => {
  it('creates one issue per note with labels, the default assignee and no cookies', async () => {
    const gh = fakeGitHub();
    const saved: AnnotationResult[] = [];
    const r = await gitHub({ fetch: gh.fetch }).send([note('a'), note('b', { extensions: { githubAssignee: { login: 'sam' } } })], { ...ctx({ assignee: 'ada' }), onResult: (x) => { saved.push(x); } });
    expect(r.ok).toBe(true);
    expect(r.message).toBe('Filed 2 issues: #12, #13.');
    const creates = gh.calls.filter((c) => c.method === 'POST');
    expect(creates[0]!.headers.authorization).toBe('Bearer github_pat_x');
    expect(creates[0]!.headers['x-github-api-version']).toBe('2022-11-28');
    expect(creates[0]!.credentials).toBe('omit');
    expect(creates[0]!.body).toMatchObject({ title: expect.stringContaining('Make this button full width'), labels: ['agentic-ui', 'staging'], assignees: ['ada'] });
    expect(creates[1]!.body.assignees).toEqual(['sam']);
    expect(saved[0]!.extensions!.github).toEqual({ repo: 'acme/shop', number: 12, url: 'https://github.com/acme/shop/issues/12' });
  });

  it('says so when GitHub silently drops the labels and the assignee', async () => {
    const gh = fakeGitHub({ 'POST /repos/acme/shop/issues': () => ({ status: 201, body: { number: 12, html_url: 'https://github.com/acme/shop/issues/12', state: 'open', labels: [], assignees: [] } }) });
    const r = await gitHub({ fetch: gh.fetch }).send([note('a')], ctx({ assignee: 'ada' }));
    expect(r.ok).toBe(true);
    expect(r.message).toContain("won't show as team pins");
    expect(r.message).toContain("didn't assign the issue");
  });

  it('never files a second issue for a note that has one, and files a batch as one', async () => {
    const gh = fakeGitHub();
    const link: GitHubLink = { repo: 'acme/shop', number: 5, url: 'https://github.com/acme/shop/issues/5' };
    const r = await gitHub({ fetch: gh.fetch }).send([note('a', { extensions: { github: link } }), note('b'), note('c')], ctx({ perBatch: true }));
    expect(r.message).toBe('Filed 2 issues: #5, #12.');
    const creates = gh.calls.filter((c) => c.method === 'POST');
    expect(creates).toHaveLength(1);
    expect(creates[0]!.body.title).toBe('[UI] 2 notes on /orders');
  });

  it('points at the settings for a bad token or a repository the token wasn\'t granted', async () => {
    const bad = fakeGitHub({ 'POST /repos/acme/shop/issues': () => ({ status: 401, body: { message: 'Bad credentials' } }) });
    expect(await gitHub({ fetch: bad.fetch }).send([note('a')], ctx())).toMatchObject({ ok: false, fix: 'settings', fields: ['token'] });
    const missing = fakeGitHub({ 'POST /repos/acme/shop/issues': () => ({ status: 404, body: { message: 'Not Found' } }) });
    const r = await gitHub({ fetch: missing.fetch }).send([note('a')], ctx());
    expect(r).toMatchObject({ ok: false, fix: 'settings', fields: ['repo'] });
    expect(r.message).toContain("wasn't granted it");
  });

  it('waits out a secondary rate limit', async () => {
    const gh = fakeGitHub({ 'POST /repos/acme/shop/issues': (_c, n) => (n === 1 ? { status: 403, headers: { 'retry-after': '0' }, body: { message: 'You have exceeded a secondary rate limit' } } : undefined) });
    const r = await gitHub({ fetch: gh.fetch, maxRetryAfterMs: 0 }).send([note('a')], ctx());
    expect(r.ok).toBe(true);
  });

  it('closes issues as not planned on delete, counting one already gone as done', async () => {
    const gh = fakeGitHub({ 'PATCH /repos/acme/shop/issues/12': () => ({ body: {} }) });
    const l = (n: number): GitHubLink => ({ repo: 'acme/shop', number: n, url: `https://github.com/acme/shop/issues/${n}` });
    const r = await gitHub({ fetch: gh.fetch }).unfile!([note('a', { extensions: { github: l(12) } }), note('b', { extensions: { github: l(99) } })], ctx());
    expect(r.ok).toBe(true);
    expect(r.message).toBe('Closed 2 issues (#12, #99) as not planned.');
    expect(gh.calls.find((c) => c.method === 'PATCH')!.body).toEqual({ state: 'closed', state_reason: 'not_planned' });
  });
});

describe('refile (Improve on a sent note)', () => {
  it('rewrites the title and body and swaps the severity label', async () => {
    const gh = fakeGitHub({
      'PATCH /repos/acme/shop/issues/12': () => ({ body: {} }),
      'DELETE /repos/acme/shop/issues/12/labels/sev-low': () => ({ body: [] }),
      'POST /repos/acme/shop/issues/12/labels': () => ({ body: [] }),
    });
    const link: GitHubLink = { repo: 'acme/shop', number: 12, url: 'https://github.com/acme/shop/issues/12' };
    const a = note('a', { extensions: { github: link }, report: { title: 'Filter button too narrow', expected: 'Full width', severity: 'High', trackers: { github: 'sev-high' } } });
    const r = await gitHub({ fetch: gh.fetch }).refile!([a], ctx(), { a: { severity: 'Low', trackers: { github: 'sev-low' } } });
    expect(r).toMatchObject({ ok: true, message: 'Updated #12 on GitHub.' });
    const patch = gh.calls.find((c) => c.method === 'PATCH')!;
    expect(patch.body.title).toBe('Filter button too narrow');
    expect(patch.body.body).toContain('Full width');
    expect(patch.body).not.toHaveProperty('labels');
    expect(gh.calls.find((c) => c.method === 'POST')!.body).toEqual({ labels: ['sev-high'] });
    expect(gh.calls.some((c) => c.method === 'DELETE' && c.path.endsWith('/labels/sev-low'))).toBe(true);
  });

  it('says so when the issue is gone', async () => {
    const gh = fakeGitHub();
    const link: GitHubLink = { repo: 'acme/shop', number: 99, url: 'https://github.com/acme/shop/issues/99' };
    const r = await gitHub({ fetch: gh.fetch }).refile!([note('a', { extensions: { github: link } })], ctx());
    expect(r.ok).toBe(false);
    expect(r.results?.[0]).toMatchObject({ id: 'a', ok: false, message: '#99 is gone from GitHub, or you can no longer see it.' });
  });
});

describe('team issues', () => {
  const issue = (number: number, assignees: string[], user = 'ada', pageUrl = 'https://staging.example.com/orders') => ({
    number, html_url: `https://github.com/acme/shop/issues/${number}`, state: 'open', user: { login: user },
    assignees: assignees.map((login) => ({ login })), body: bodyFor([note(`n${number}`, { page: { ...note('x').page, url: pageUrl } })]),
  });

  it('lists free issues and the user\'s own for this site, skipping pull requests and other sites', async () => {
    const gh = fakeGitHub({
      'GET /repos/acme/shop/issues': () => ({ body: [
        issue(1, []), issue(2, ['sam']), issue(3, ['tess']), issue(4, ['sam'], 'tess'), issue(5, [], 'ada', 'https://other.example.com/'),
        { ...issue(6, []), pull_request: {} },
      ] }),
    });
    const notes = await gitHub({ fetch: gh.fetch }).teamNotes(CONFIG, 'https://staging.example.com');
    expect(notes.map((n) => n.key)).toEqual(['#1', '#3', '#4']);
    expect(notes[0]).toMatchObject({ source: 'github', assignee: null, reporter: { id: 'ada' }, yours: { assignee: false, reporter: false } });
    expect(notes[1]!.yours).toEqual({ assignee: true, reporter: false });
    expect(notes[2]).toMatchObject({ assignee: { id: 'sam' }, yours: { assignee: false, reporter: true } });
  });

  it('picks a free issue by assigning the user', async () => {
    const gh = fakeGitHub({
      'GET /repos/acme/shop/issues/1': () => ({ body: issue(1, []) }),
      'POST /repos/acme/shop/issues/1/assignees': () => ({ status: 201, body: issue(1, ['tess']) }),
    });
    const r = await gitHub({ fetch: gh.fetch }).pick(CONFIG, 1);
    expect(r.ok).toBe(true);
    expect(r.message).toContain('You picked #1.');
  });

  it('refuses an issue someone has, and notices when GitHub ignored the self-assignment', async () => {
    const taken = fakeGitHub({ 'GET /repos/acme/shop/issues/1': () => ({ body: issue(1, ['sam']) }) });
    expect(await gitHub({ fetch: taken.fetch }).pick(CONFIG, 1)).toEqual({ ok: false, message: 'sam already picked #1.' });
    const ignored = fakeGitHub({
      'GET /repos/acme/shop/issues/1': () => ({ body: issue(1, []) }),
      'POST /repos/acme/shop/issues/1/assignees': () => ({ status: 201, body: issue(1, []) }),
    });
    const r = await gitHub({ fetch: ignored.fetch }).pick(CONFIG, 1);
    expect(r.ok).toBe(false);
    expect(r.message).toContain('write or triage access');
  });

  it('settles two picks at once from the events: the later one steps back', async () => {
    const gh = fakeGitHub({
      'GET /repos/acme/shop/issues/1': () => ({ body: issue(1, []) }),
      'POST /repos/acme/shop/issues/1/assignees': () => ({ status: 201, body: issue(1, ['sam', 'tess']) }),
      'GET /repos/acme/shop/issues/1/events': () => ({ body: [{ id: 8, event: 'assigned', assignee: { login: 'tess' } }, { id: 7, event: 'assigned', assignee: { login: 'sam' } }] }),
      'DELETE /repos/acme/shop/issues/1/assignees': () => ({ body: issue(1, ['sam']) }),
    });
    const r = await gitHub({ fetch: gh.fetch }).pick(CONFIG, 1);
    expect(r).toEqual({ ok: false, message: 'sam picked #1 just before you.' });
    expect(gh.calls.find((c) => c.method === 'DELETE')!.body).toEqual({ assignees: ['tess'] });
  });

  it('releases only the user\'s own issue', async () => {
    const mine = fakeGitHub({ 'GET /repos/acme/shop/issues/1': () => ({ body: issue(1, ['tess']) }), 'DELETE /repos/acme/shop/issues/1/assignees': () => ({ body: issue(1, []) }) });
    expect((await gitHub({ fetch: mine.fetch }).release(CONFIG, 1)).ok).toBe(true);
    const theirs = fakeGitHub({ 'GET /repos/acme/shop/issues/1': () => ({ body: issue(1, ['sam']) }) });
    expect(await gitHub({ fetch: theirs.fetch }).release(CONFIG, 1)).toEqual({ ok: false, message: "#1 is sam's now, not yours." });
  });
});
