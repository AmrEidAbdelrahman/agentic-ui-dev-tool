import { describe, expect, it } from 'vitest';
import { toMarkdown, type Annotation, type AnnotationResult } from '@agentic-ui/core';
import {
  agentJson, apiBase, decodeDataUrl, descriptionFor, DESCRIPTION_MAX, fieldValue, jira, labelsFor, markdownToAdf, noteForIssue,
  notesFromDescription, summaryFor, type JiraConfig,
} from '../src/index.js';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function note(id: string, extra: Partial<Annotation> = {}): Annotation {
  return {
    schemaVersion: 1, id, createdAt: '2026-11-12T10:00:00.000Z', comment: 'Make this button full width on mobile', status: 'draft',
    page: { url: 'https://staging.example.com/orders', title: 'Orders', viewport: { width: 390, height: 844, dpr: 3 }, colorScheme: 'light' },
    target: {
      kind: 'element',
      elements: [{
        selector: 'button[data-testid="filter-apply"]', tag: 'button', rect: { x: 0, y: 0, width: 100, height: 30 },
        anchors: { text: 'Apply filters', testId: 'filter-apply' }, styles: { width: '100px' },
      }],
    },
    build: { env: 'staging', commit: '4f2c9e1' },
    screenshot: { dataUrl: PNG, rect: { x: 1, y: 2, width: 3, height: 4 } },
    ...extra,
  };
}

const CONFIG: Partial<JiraConfig> = {
  site: 'https://acme.atlassian.net/', email: 'tester@example.com', token: 'tok', project: 'SHOP', issueType: '10001',
};

interface Call { method: string; url: string; headers: Record<string, string>; body: unknown; credentials?: RequestCredentials }

/** A fake Jira: records calls and answers from a route table. */
function fakeJira(routes: Record<string, (c: Call, n: number) => { status?: number; body?: unknown }> = {}) {
  const calls: Call[] = [];
  const counts = new Map<string, number>();
  let issue = 141;
  const fakeFetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const c: Call = { method: init.method ?? 'GET', url, headers: init.headers as Record<string, string>, body: init.body, credentials: init.credentials };
    calls.push(c);
    const path = new URL(url).pathname;
    const routeKey = `${c.method} ${path.replace(/SHOP-\d+/, 'KEY')}`;
    const n = (counts.get(routeKey) ?? 0) + 1;
    counts.set(routeKey, n);
    const route = routes[routeKey];
    let res: { status?: number; body?: unknown } | undefined = route?.(c, n);
    if (!res && routeKey === 'POST /rest/api/3/issue') res = { status: 201, body: { key: `SHOP-${++issue}` } };
    if (!res && routeKey === 'POST /rest/api/3/issue/KEY/attachments') res = { status: 200, body: [] };
    res ??= { status: 404, body: { errorMessages: ['not found'] } };
    return new Response(res.body === undefined ? null : JSON.stringify(res.body), { status: res.status ?? 200 });
  }) as typeof fetch;
  return { calls, fetch: fakeFetch };
}

describe('issue content', () => {
  it('builds the summary from component or text and the comment, within 255 characters', () => {
    expect(summaryFor(note('a'))).toBe('[UI] "Apply filters": Make this button full width on mobile');
    const withComponent = note('a');
    if (withComponent.target.kind === 'element') withComponent.target.elements[0]!.component = { framework: 'react', name: 'FilterPanel', hierarchy: [] };
    expect(summaryFor(withComponent)).toBe('[UI] FilterPanel "Apply filters": Make this button full width on mobile');
    expect(summaryFor(note('a', { comment: 'x'.repeat(400) })).length).toBeLessThanOrEqual(255);
  });

  it('adds the environment label and removes spaces', () => {
    expect(labelsFor({ labels: 'agentic-ui, ui polish' }, note('a'))).toEqual(['agentic-ui', 'ui-polish', 'staging']);
  });

  it('writes comment, details, environment and a collapsed agent context', () => {
    const d = descriptionFor([note('a')]);
    const text = JSON.stringify(d);
    expect(d.content[0]).toEqual({ type: 'paragraph', content: [{ type: 'text', text: 'Make this button full width on mobile' }] });
    expect(text).toContain('Environment: staging, build 4f2c9e1');
    expect(text).toContain('Component: not available on this build');
    expect(text).toContain('Search for: data-testid=\\"filter-apply\\"');
    const exp = d.content.at(-1) as { type: string; attrs: { title: string }; content: Array<{ type: string; content: Array<{ text: string }> }> };
    expect(exp.type).toBe('expand');
    expect(exp.attrs.title).toBe('Agent context (annotation.json)');
    const json = JSON.parse(exp.content[0]!.content[0]!.text) as Annotation;
    expect(json.id).toBe('a');
    expect(json.screenshot).toEqual({ rect: { x: 1, y: 2, width: 3, height: 4 } }); // image left out
    expect(text).not.toContain('"ID: ');
  });

  it('drops styles, then the JSON, when the description would be too long', () => {
    const big = note('a', { comment: 'y' });
    if (big.target.kind === 'element') {
      big.target.elements = Array.from({ length: 20 }, (_, i) => ({
        selector: `div:nth-child(${i})`, tag: 'div', rect: { x: 0, y: 0, width: 1, height: 1 }, anchors: { text: 't'.repeat(100) },
        styles: Object.fromEntries(Array.from({ length: 15 }, (_, j) => [`p${j}`, 'v'.repeat(60)])),
      }));
    }
    const d = descriptionFor([big]);
    expect(JSON.stringify(d).length).toBeLessThanOrEqual(DESCRIPTION_MAX);
    expect(JSON.stringify(d)).not.toContain('vvvvvvvvvv');

    const huge = note('b', { comment: 'z'.repeat(40_000) });
    const d2 = JSON.stringify(descriptionFor([huge]));
    expect(d2).toContain('The full JSON is in the annotation.json attachment.');
  });

  it('converts the markdown subset to ADF', () => {
    expect(markdownToAdf('### 1. Title\nPage: https://x.test/a (390x844)\nText: "Hi"\n\n- one\n- two\n\n```json\n{}\n```')).toEqual([
      { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: '1. Title' }] },
      { type: 'paragraph', content: [
        { type: 'text', text: 'Page: ' }, { type: 'text', text: 'https://x.test/a', marks: [{ type: 'link', attrs: { href: 'https://x.test/a' } }] },
        { type: 'text', text: ' (390x844)' }, { type: 'hardBreak' }, { type: 'text', text: 'Text: "Hi"' },
      ] },
      { type: 'bulletList', content: [
        { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'one' }] }] },
        { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'two' }] }] },
      ] },
      { type: 'codeBlock', attrs: { language: 'json' }, content: [{ type: 'text', text: '{}' }] },
    ]);
    // Core's whole formatter output converts without loss of lines.
    const nodes = markdownToAdf(toMarkdown([note('a'), note('b')]));
    expect(nodes.filter((n) => n.type === 'heading' && n.attrs.level === 3)).toHaveLength(2);
  });

  it('converts required field values by type', () => {
    expect(fieldValue({ type: 'option' }, 'High')).toEqual({ value: 'High' });
    expect(fieldValue({ type: 'array', items: 'option' }, 'a, b')).toEqual([{ value: 'a' }, { value: 'b' }]);
    expect(fieldValue({ type: 'number' }, '3')).toBe(3);
    expect(fieldValue({ type: 'any' }, '{"id":"1"}')).toEqual({ id: '1' });
    expect(fieldValue(undefined, 'text')).toBe('text');
  });

  it('decodes screenshots and leaves them out of the agent JSON', () => {
    expect(decodeDataUrl(PNG)?.ext).toBe('png');
    expect(decodeDataUrl('data:text/html;base64,AAAA')).toBeNull();
    expect(JSON.stringify(agentJson(note('a')))).not.toContain('base64');
    const more = note('b', { moreScreenshots: [{ dataUrl: PNG, rect: { x: 0, y: 0, width: 1, height: 1 } }] });
    expect(JSON.stringify(agentJson(more))).not.toContain('base64');
    expect(JSON.stringify(noteForIssue(more))).not.toContain('moreScreenshots');
  });
});

describe('sending', () => {
  it('creates one issue per note with Basic auth, no cookies, attachments, and link back', async () => {
    const jiraApi = fakeJira();
    const h = jira({ fetch: jiraApi.fetch, retryDelayMs: 1 });
    const progress: AnnotationResult[] = [];
    const res = await h.send([note('a'), note('b')], { toMarkdown, config: CONFIG, onResult: (r) => { progress.push(structuredClone(r)); } });

    expect(res.ok).toBe(true);
    expect(res.message).toBe('Filed 2 Jira issues: SHOP-142, SHOP-143.');
    expect(res.links).toEqual(['https://acme.atlassian.net/browse/SHOP-142', 'https://acme.atlassian.net/browse/SHOP-143']);
    expect(res.results?.map((r) => r.extensions?.jira)).toEqual([
      { key: 'SHOP-142', url: 'https://acme.atlassian.net/browse/SHOP-142', attachments: 'done' },
      { key: 'SHOP-143', url: 'https://acme.atlassian.net/browse/SHOP-143', attachments: 'done' },
    ]);
    // The key is reported before the attachments are uploaded.
    expect(progress[0]).toMatchObject({ id: 'a', extensions: { jira: { key: 'SHOP-142', attachments: 'pending' } } });

    const create = jiraApi.calls[0]!;
    expect(create.url).toBe('https://acme.atlassian.net/rest/api/3/issue');
    expect(create.credentials).toBe('omit');
    expect(create.headers.authorization).toBe(`Basic ${btoa('tester@example.com:tok')}`);
    const fields = (JSON.parse(create.body as string) as { fields: Record<string, any> }).fields;
    expect(fields).toMatchObject({ project: { key: 'SHOP' }, issuetype: { id: '10001' }, labels: ['agentic-ui', 'staging'] });
    expect(fields.description.type).toBe('doc');

    const upload = jiraApi.calls[1]!;
    expect(upload.url).toBe('https://acme.atlassian.net/rest/api/3/issue/SHOP-142/attachments');
    expect(upload.headers['x-atlassian-token']).toBe('no-check');
    const files = (upload.body as FormData).getAll('file') as File[];
    expect(files.map((f) => f.name)).toEqual(['screenshot.png', 'annotation.json']);
  });

  it('files one issue for the whole batch when asked', async () => {
    const jiraApi = fakeJira();
    const res = await jira({ fetch: jiraApi.fetch }).send([note('a'), note('b')], { toMarkdown, config: { ...CONFIG, perBatch: true } });
    expect(res.message).toBe('Filed 1 Jira issue: SHOP-142.');
    expect(res.results?.map((r) => r.link)).toEqual(['https://acme.atlassian.net/browse/SHOP-142', 'https://acme.atlassian.net/browse/SHOP-142']);
    const fields = (JSON.parse(jiraApi.calls[0]!.body as string) as { fields: Record<string, any> }).fields;
    expect(fields.summary).toBe('[UI] 2 notes on /orders');
    const files = (jiraApi.calls[1]!.body as FormData).getAll('file') as File[];
    expect(files.map((f) => f.name)).toEqual(['screenshot-1.png', 'screenshot-2.png', 'annotation.json']);
  });

  it('never creates a second issue for a note that already has one', async () => {
    const jiraApi = fakeJira();
    const filed = note('a', { extensions: { jira: { key: 'SHOP-9', url: 'https://acme.atlassian.net/browse/SHOP-9', attachments: 'done' } } });
    const res = await jira({ fetch: jiraApi.fetch }).send([filed, note('b')], { toMarkdown, config: CONFIG });
    expect(jiraApi.calls.filter((c) => c.url.endsWith('/rest/api/3/issue'))).toHaveLength(1);
    expect(res.results?.map((r) => r.link)).toEqual(['https://acme.atlassian.net/browse/SHOP-9', 'https://acme.atlassian.net/browse/SHOP-142']);
  });

  it('retries a failed attachment without creating another issue', async () => {
    const jiraApi = fakeJira({ 'POST /rest/api/3/issue/KEY/attachments': (_c, n) => (n < 3 ? { status: 500 } : { status: 200, body: [] }) });
    const res = await jira({ fetch: jiraApi.fetch, retryDelayMs: 1 }).send([note('a')], { toMarkdown, config: CONFIG });
    expect(res.ok).toBe(true);
    expect(jiraApi.calls.filter((c) => c.url.endsWith('/rest/api/3/issue'))).toHaveLength(1);
    expect(res.results?.[0]?.extensions?.jira).toMatchObject({ attachments: 'done' });
  });

  it('keeps the issue when attachments keep failing, and can retry later', async () => {
    let fail = true;
    const jiraApi = fakeJira({ 'POST /rest/api/3/issue/KEY/attachments': () => (fail ? { status: 500 } : { status: 200, body: [] }) });
    const h = jira({ fetch: jiraApi.fetch, retryDelayMs: 1 });
    const res = await h.send([note('a')], { toMarkdown, config: CONFIG });
    expect(res.ok).toBe(true);
    expect(res.message).toContain("couldn't get the screenshot attached");
    expect(res.results?.[0]?.extensions?.jira).toMatchObject({ key: 'SHOP-142', attachments: 'failed' });
    fail = false;
    const again = await h.retryAttachments(note('a', { extensions: res.results![0]!.extensions }), CONFIG);
    expect(again.extensions?.jira).toMatchObject({ attachments: 'done' });
  });

  it('stops at the first failed issue and reports which notes were filed', async () => {
    const jiraApi = fakeJira({
      'POST /rest/api/3/issue': (_c, n) => (n === 1 ? { status: 201, body: { key: 'SHOP-1' } } : { status: 400, body: { errors: { customfield_10010: 'Team is required.' } } }),
    });
    const res = await jira({ fetch: jiraApi.fetch }).send([note('a'), note('b'), note('c')], { toMarkdown, config: CONFIG });
    expect(res.ok).toBe(false);
    expect(res.message).toBe('Created 1 of 3 issues, then: Jira returned 400: customfield_10010: Team is required..');
    expect(res.fix).toBe('settings');
    expect(res.fields).toEqual(['fieldValues']);
    expect(res.results?.map((r) => [r.id, r.ok])).toEqual([['a', true], ['b', false], ['c', false]]);
  });

  it('asks for a new token on 401', async () => {
    const jiraApi = fakeJira({ 'POST /rest/api/3/issue': () => ({ status: 401 }) });
    const res = await jira({ fetch: jiraApi.fetch }).send([note('a')], { toMarkdown, config: CONFIG });
    expect(res).toMatchObject({ ok: false, fix: 'settings', fields: ['token'] });
    expect(res.message).toContain('If the token has expired');
    expect(res.message).toContain('set Token type to scoped');
  });

  it('names missing settings', async () => {
    const res = await jira({ fetch: fakeJira().fetch }).send([note('a')], { toMarkdown, config: { site: 'https://a.atlassian.net' } });
    expect(res).toMatchObject({ ok: false, fix: 'settings' });
    expect(res.fields?.sort()).toEqual(['email', 'issueType', 'project', 'token']);
  });

  it('sends required field values converted by type', async () => {
    const jiraApi = fakeJira({
      'GET /rest/api/3/issue/createmeta/SHOP/issuetypes/10001': () => ({ body: { fields: [{ fieldId: 'customfield_1', name: 'Team', required: true, schema: { type: 'option' } }], total: 1 } }),
    });
    await jira({ fetch: jiraApi.fetch }).send([note('a')], { toMarkdown, config: { ...CONFIG, fieldValues: JSON.stringify({ customfield_1: 'Web' }) } });
    const create = jiraApi.calls.find((c) => c.url.endsWith('/rest/api/3/issue'))!;
    expect((JSON.parse(create.body as string) as { fields: Record<string, unknown> }).fields.customfield_1).toEqual({ value: 'Web' });
  });
});

describe('setup', () => {
  it('uses the API gateway for scoped tokens and looks up the cloud ID', async () => {
    expect(apiBase({ site: 'https://a.atlassian.net', tokenKind: 'scoped', cloudId: 'abc' })).toBe('https://api.atlassian.com/ex/jira/abc');
    expect(() => apiBase({ site: 'https://a.atlassian.net', tokenKind: 'scoped' })).toThrow(/cloud ID/);
    const jiraApi = fakeJira({ 'GET /_edge/tenant_info': () => ({ body: { cloudId: 'cid-1' } }) });
    expect(await jira({ fetch: jiraApi.fetch }).configOptions!('cloudId', { site: 'https://acme.atlassian.net' })).toEqual([{ value: 'cid-1', label: 'cid-1' }]);

    const scoped = fakeJira();
    await jira({ fetch: scoped.fetch }).send([note('a')], { toMarkdown, config: { ...CONFIG, tokenKind: 'scoped', cloudId: 'cid-1' } });
    expect(scoped.calls[0]!.url).toBe('https://api.atlassian.com/ex/jira/cid-1/rest/api/3/issue');
    // Browse links still use the site.
  });

  it('lists projects, issue types, and required fields without defaults', async () => {
    const jiraApi = fakeJira({
      'GET /rest/api/3/project/search': () => ({ body: { values: [{ key: 'SHOP', name: 'Shop' }], isLast: true } }),
      'GET /rest/api/3/issue/createmeta/SHOP/issuetypes': () => ({ body: { issueTypes: [{ id: '1', name: 'Bug' }, { id: '2', name: 'Sub-task', subtask: true }] } }),
      'GET /rest/api/3/issue/createmeta/SHOP/issuetypes/1': () => ({
        body: { fields: [
          { fieldId: 'summary', name: 'Summary', required: true },
          { fieldId: 'customfield_1', name: 'Team', required: true },
          { fieldId: 'priority', name: 'Priority', required: true, hasDefaultValue: true },
          { fieldId: 'customfield_2', name: 'Notes', required: false },
        ], total: 4 },
      }),
    });
    const h = jira({ fetch: jiraApi.fetch });
    const base = { ...CONFIG, issueType: '1' } as Record<string, unknown>;
    expect(await h.configOptions!('project', base)).toEqual([{ value: 'SHOP', label: 'Shop (SHOP)' }]);
    expect(await h.configOptions!('issueType', base)).toEqual([{ value: '1', label: 'Bug' }]);
    expect(await h.configOptions!('fieldValues', base)).toEqual([{ value: 'customfield_1', label: 'Team' }]);
  });
});

describe('assignee', () => {
  const fieldsOf = (calls: Array<{ url: string; body: unknown }>) =>
    (JSON.parse(calls.find((c) => c.url.endsWith('/rest/api/3/issue'))!.body as string) as { fields: Record<string, unknown> }).fields;

  it('assigns the default person from settings', async () => {
    const api = fakeJira();
    await jira({ fetch: api.fetch }).send([note('a')], { toMarkdown, config: { ...CONFIG, assignee: 'acc-default' } });
    expect(fieldsOf(api.calls).assignee).toEqual({ accountId: 'acc-default' });
  });

  it('uses the note\'s own choice over the default, including Unassigned', async () => {
    const api = fakeJira();
    const h = jira({ fetch: api.fetch });
    await h.send([note('a', { extensions: { jiraAssignee: { accountId: 'acc-sam', displayName: 'Sam' } } })], { toMarkdown, config: { ...CONFIG, assignee: 'acc-default' } });
    expect(fieldsOf(api.calls).assignee).toEqual({ accountId: 'acc-sam' });
    const api2 = fakeJira();
    await jira({ fetch: api2.fetch }).send([note('b', { extensions: { jiraAssignee: { accountId: '' } } })], { toMarkdown, config: { ...CONFIG, assignee: 'acc-default' } });
    expect(fieldsOf(api2.calls).assignee).toBeNull();
  });

  it('leaves the assignee to Jira when nothing is chosen', async () => {
    const api = fakeJira();
    await jira({ fetch: api.fetch }).send([note('a')], { toMarkdown, config: CONFIG });
    expect('assignee' in fieldsOf(api.calls)).toBe(false);
  });

  it('lists active people who can be assigned in the project, by name', async () => {
    const api = fakeJira({
      'GET /rest/api/3/user/assignable/search': () => ({ body: [
        { accountId: '2', displayName: 'Zoe', active: true, accountType: 'atlassian' },
        { accountId: '1', displayName: 'Ada', active: true, accountType: 'atlassian' },
        { accountId: '3', displayName: 'Old', active: false, accountType: 'atlassian' },
        { accountId: '4', displayName: 'Automation', active: true, accountType: 'app' },
      ] }),
    });
    expect(await jira({ fetch: api.fetch }).configOptions!('assignee', CONFIG as Record<string, unknown>)).toEqual([
      { value: '1', label: 'Ada' }, { value: '2', label: 'Zoe' },
    ]);
    expect(api.calls[0]!.url).toContain('/rest/api/3/user/assignable/search?project=SHOP');
  });

  it('points the settings form at the assignee when Jira rejects it', async () => {
    const api = fakeJira({ 'POST /rest/api/3/issue': () => ({ status: 400, body: { errors: { assignee: 'User cannot be assigned issues.' } } }) });
    const res = await jira({ fetch: api.fetch }).send([note('a')], { toMarkdown, config: { ...CONFIG, assignee: 'x' } });
    expect(res).toMatchObject({ ok: false, fix: 'settings', fields: ['assignee'] });
  });
});

describe('checkConfig', () => {
  it('signs in and names the account', async () => {
    const api = fakeJira({ 'GET /rest/api/3/myself': () => ({ body: { displayName: 'Tess Tester' } }) });
    expect(await jira({ fetch: api.fetch }).checkConfig!(CONFIG as Record<string, unknown>)).toEqual({ ok: true, message: 'Connected as Tess Tester.' });
  });

  it('looks up the cloud ID for scoped tokens and returns it for the form', async () => {
    const api = fakeJira({
      'GET /_edge/tenant_info': () => ({ body: { cloudId: 'cid-9' } }),
      'GET /ex/jira/cid-9/rest/api/3/myself': () => ({ body: { displayName: 'Tess' } }),
    });
    const r = await jira({ fetch: api.fetch }).checkConfig!({ ...CONFIG, tokenKind: 'scoped' } as Record<string, unknown>);
    expect(r).toEqual({ ok: true, message: 'Connected as Tess.', config: { cloudId: 'cid-9' } });
  });

  it('explains a rejected token and missing fields', async () => {
    const api = fakeJira({ 'GET /rest/api/3/myself': () => ({ status: 401 }) });
    expect((await jira({ fetch: api.fetch }).checkConfig!(CONFIG as Record<string, unknown>)).message).toContain('If the token has expired');
    expect(await jira({ fetch: api.fetch }).checkConfig!({ site: 'https://a.atlassian.net' })).toEqual({ ok: false, message: 'Fill in Email, API token first.' });
  });

  it('connects a scoped token without read:jira-user, and says what the scope is for', async () => {
    const scopeError = () => ({ status: 401, body: { code: 401, message: 'Unauthorized; scope does not match' } });
    const api = fakeJira({
      'GET /ex/jira/cid-1/rest/api/3/myself': scopeError,
      'GET /ex/jira/cid-1/rest/api/3/project/search': () => ({ body: { values: [], isLast: true } }),
    });
    const r = await jira({ fetch: api.fetch }).checkConfig!({ ...CONFIG, tokenKind: 'scoped', cloudId: 'cid-1' } as Record<string, unknown>);
    expect(r).toEqual({ ok: true, message: 'Connected. Add the read:jira-user scope to your token to choose assignees.' });
  });

  it('names the missing scope instead of calling the token expired', async () => {
    const api = fakeJira({ 'GET /ex/jira/cid-1/rest/api/3/user/assignable/search': () => ({ status: 401, body: { code: 401, message: 'Unauthorized; scope does not match' } }) });
    await expect(jira({ fetch: api.fetch }).configOptions!('assignee', { ...CONFIG, tokenKind: 'scoped', cloudId: 'cid-1' } as Record<string, unknown>))
      .rejects.toThrow('The API token is missing the read:jira-user scope.');
    const api2 = fakeJira({ 'POST /ex/jira/cid-1/rest/api/3/issue': () => ({ status: 401, body: { code: 401, message: 'Unauthorized; scope does not match' } }) });
    const res = await jira({ fetch: api2.fetch }).send([note('a')], { toMarkdown, config: { ...CONFIG, tokenKind: 'scoped', cloudId: 'cid-1' } });
    expect(res.message).toContain('missing the write:jira-work scope');
  });

  it('says to allow access when the site can\'t be reached', async () => {
    const failing = (async () => { throw new TypeError('Failed to fetch'); }) as typeof fetch;
    const r = await jira({ fetch: failing }).checkConfig!({ ...CONFIG, tokenKind: 'scoped' } as Record<string, unknown>);
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/allow access to the site when Chrome asks/);
  });
});

describe('team notes', () => {
  it('stores where each note points on its issue, without the screenshot or styles', async () => {
    const api = fakeJira({ 'PUT /rest/api/3/issue/KEY/properties/agentic-ui': () => ({ status: 200 }) });
    await jira({ fetch: api.fetch }).send([note('a', { details: { scroll: { y: 1, height: 2, percent: 3 } } })], { toMarkdown, config: CONFIG });
    const put = api.calls.find((c) => c.method === 'PUT')!;
    expect(put.url).toBe('https://acme.atlassian.net/rest/api/3/issue/SHOP-142/properties/agentic-ui');
    const { v, notes } = JSON.parse(put.body as string) as { v: number; notes: Annotation[] };
    expect(v).toBe(1);
    expect(notes[0]).toMatchObject({ id: 'a', comment: 'Make this button full width on mobile', page: { url: 'https://staging.example.com/orders' } });
    expect(notes[0]!.screenshot).toBeUndefined();
    expect(notes[0]!.details).toBeUndefined();
    expect(JSON.stringify(notes[0])).not.toContain('"styles"');
  });

  it('still files the issue when the property can\'t be saved', async () => {
    const api = fakeJira({ 'PUT /rest/api/3/issue/KEY/properties/agentic-ui': () => ({ status: 403 }) });
    const res = await jira({ fetch: api.fetch }).send([note('a')], { toMarkdown, config: CONFIG });
    expect(res.ok).toBe(true);
  });

  it('reads the project\'s open issues for one site, from the property or, for older issues, the description', async () => {
    const other = note('elsewhere', { page: { url: 'https://other.example.com/', title: '', viewport: { width: 1, height: 1, dpr: 1 }, colorScheme: 'light' } });
    const api = fakeJira({
      'POST /rest/api/3/search/jql': (c, n) => {
        const body = JSON.parse(c.body as string) as { jql: string; properties?: string[] };
        if (n === 1) {
          expect(body.jql).toBe('project = "SHOP" AND labels = "agentic-ui" AND statusCategory != Done AND (assignee is EMPTY OR assignee = currentUser() OR reporter = currentUser()) ORDER BY created DESC');
          expect(body.properties).toEqual(['agentic-ui']);
          return { body: { issues: [
            { key: 'SHOP-142', fields: { status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } }, assignee: { displayName: 'Ada' }, reporter: { displayName: 'Sam' } }, properties: { 'agentic-ui': { notes: [noteForIssue(note('a')), noteForIssue(other)] } } },
            { key: 'SHOP-7', fields: { status: { name: 'To Do' }, assignee: null }, properties: {} },
          ] } };
        }
        expect(body.jql).toBe('key in (SHOP-7)');
        return { body: { issues: [{ key: 'SHOP-7', fields: { description: descriptionFor([note('old')]) } }] } };
      },
    });
    const notes = await jira({ fetch: api.fetch }).teamNotes(CONFIG as Record<string, unknown>, 'https://staging.example.com');
    expect(notes.map((t) => [t.key, t.annotation.id, t.status])).toEqual([['SHOP-142', 'a', 'In Progress'], ['SHOP-7', 'old', 'To Do']]);
    expect(notes[0]!.lines).toEqual(['Assignee: Ada', 'Reported by Sam']);
    expect(notes[1]!.lines).toEqual(['Assignee: Unassigned']);
    expect(notes[0]!.url).toBe('https://acme.atlassian.net/browse/SHOP-142');
  });

  it('finds notes in a description, alone or in a batch', () => {
    expect(notesFromDescription(descriptionFor([note('a'), note('b')])).map((a) => a.id)).toEqual(['a', 'b']);
    expect(notesFromDescription({ type: 'doc', content: [{ type: 'codeBlock', content: [{ type: 'text', text: '{"not":"ours"}' }] }] })).toEqual([]);
  });
});

describe('flows', () => {
  const flow = (size = 2048) => ({
    title: 'Checkout total is wrong after applying a coupon',
    description: 'Steps:\n- add two items\n- apply SAVE10',
    video: new Blob([new Uint8Array(size)], { type: 'video/mp4' }),
    fileName: 'flow-2026-11-14-0420.mp4',
    page: { url: 'https://staging.example.com/cart', title: 'Cart' },
    startedAt: '2026-11-14T04:20:00.000Z',
    durationMs: 42_000,
    size: { width: 1280, height: 720 },
    env: 'staging',
  });

  it('files one issue with the title, description, recording facts, and the video attached', async () => {
    const f = fakeJira({ 'GET /rest/api/3/attachment/meta': () => ({ body: { enabled: true, uploadLimit: 10_000_000 } }) });
    const r = await jira({ fetch: f.fetch }).fileFlow(flow(), { ...CONFIG, assignee: 'acc-ada' });
    expect(r).toEqual({ key: 'SHOP-142', url: 'https://acme.atlassian.net/browse/SHOP-142', attached: true, message: 'Filed SHOP-142 with the video.' });

    const create = f.calls.find((c) => c.method === 'POST' && c.url.endsWith('/rest/api/3/issue'))!;
    const { fields } = JSON.parse(String(create.body)) as { fields: Record<string, any> };
    expect(fields.summary).toBe('Checkout total is wrong after applying a coupon');
    expect(fields.labels).toEqual(['agentic-ui', 'staging']);
    expect(fields.assignee).toEqual({ accountId: 'acc-ada' });
    const text = JSON.stringify(fields.description);
    expect(fields.description.content[0].type).toBe('paragraph');
    expect(fields.description.content[1].type).toBe('bulletList');
    for (const s of ['Recorded flow', 'Page: Cart – ', '"href":"https://staging.example.com/cart"', 'Length: 0:42', '1280×720, attached as flow-2026-11-14-0420.mp4', 'Environment: staging']) expect(text).toContain(s);

    const upload = f.calls.find((c) => c.url.endsWith('/issue/SHOP-142/attachments'))!;
    const file = (upload.body as FormData).get('file') as File;
    expect([file.name, file.type, file.size]).toEqual(['flow-2026-11-14-0420.mp4', 'video/mp4', 2048]);
    expect(create.credentials).toBe('omit');
  });

  it('keeps the issue but says so when the video is over the site\'s attachment limit', async () => {
    const f = fakeJira({ 'GET /rest/api/3/attachment/meta': () => ({ body: { enabled: true, uploadLimit: 1024 * 1024 } }) });
    const r = await jira({ fetch: f.fetch }).fileFlow(flow(3 * 1024 * 1024), CONFIG);
    expect(r.attached).toBe(false);
    expect(r.message).toBe('Filed SHOP-142, but the video (3.0 MB) is over this Jira site\'s 1.0 MB attachment limit. Download it from the recording and attach a shorter one.');
    // flow.json still goes up; the video doesn't.
    const uploads = f.calls.filter((c) => c.url.includes('/attachments'));
    expect(uploads.flatMap((c) => ((c.body as FormData).getAll('file') as File[]).map((x) => x.name))).toEqual(['flow.json']);
  });

  it('uses the page when there is no title, and retries a failed upload without a second issue', async () => {
    const f = fakeJira({ 'POST /rest/api/3/issue/KEY/attachments': (_c, n) => (n === 1 ? { status: 502 } : { body: [] }) });
    const r = await jira({ fetch: f.fetch, retryDelayMs: 1 }).fileFlow({ ...flow(), title: '  ' }, CONFIG);
    expect(r.attached).toBe(true);
    expect(f.calls.filter((c) => c.method === 'POST' && c.url.endsWith('/rest/api/3/issue'))).toHaveLength(1);
    const { fields } = JSON.parse(String(f.calls.find((c) => c.url.endsWith('/rest/api/3/issue'))!.body)) as { fields: { summary: string } };
    expect(fields.summary).toBe('Flow on /cart');
  });

  it('lists the steps and problems, and attaches step screenshots and flow.json', async () => {
    const f = fakeJira();
    const steps = [
      note('s1', { comment: 'Coupon field accepts it', flow: { id: 'f', step: 1, t: 4_000 } }),
      note('s2', { comment: 'Total did not change', flow: { id: 'f', step: 2, t: 12_500 }, screenshot: undefined }),
    ];
    const events = [
      { t: 13_000, kind: 'network' as const, message: 'POST /api/cart/coupon 500', count: 1, request: { method: 'POST', url: '/api/cart/coupon', status: 500 }, page: '/cart' },
      { t: 13_100, kind: 'error' as const, message: 'TypeError: x is undefined', source: 'cart.js:42', count: 3, page: '/cart' },
    ];
    const r = await jira({ fetch: f.fetch }).fileFlow({ ...flow(), steps, events, counts: { error: 3, warning: 0, network: 1 } }, CONFIG);
    expect(r.message).toBe('Filed SHOP-142 with the video.');

    const { fields } = JSON.parse(String(f.calls.find((c) => c.url.endsWith('/rest/api/3/issue'))!.body)) as { fields: { description: { content: Array<{ type: string; content?: unknown[] }> } } };
    const types = fields.description.content.map((n) => n.type);
    expect(types).toEqual(['paragraph', 'bulletList', 'heading', 'orderedList', 'heading', 'bulletList', 'heading', 'bulletList']);
    const text = JSON.stringify(fields.description);
    expect(text).toContain('0:04 · \\"Apply filters\\": Coupon field accepts it · /orders (step-1 screenshot)');
    expect(text).toContain('0:13 · \\"Apply filters\\": Total did not change · /orders"');
    expect(text).toContain('Problems while recording: 3 errors, 1 failed request');
    expect(text).toContain('0:13 · Error: TypeError: x is undefined (cart.js:42, /cart) ×3');

    const uploads = f.calls.filter((c) => c.url.endsWith('/issue/SHOP-142/attachments'));
    expect(uploads).toHaveLength(2);
    const files = (uploads[1]!.body as FormData).getAll('file') as File[];
    expect(files.map((x) => x.name)).toEqual(['step-1.png', 'flow.json']);
    const json = JSON.parse(await files[1]!.text()) as { steps: Annotation[]; events: unknown[]; flow: { video: string } };
    expect(json.steps.map((a) => a.flow?.step)).toEqual([1, 2]);
    expect(json.steps[0]!.screenshot?.dataUrl).toBeUndefined();
    expect(json.events).toHaveLength(2);
    expect(json.flow.video).toBe('flow-2026-11-14-0420.mp4');
  });

  it('throws on settings problems before creating anything', async () => {
    const f = fakeJira();
    await expect(jira({ fetch: f.fetch }).fileFlow(flow(), { site: 'https://acme.atlassian.net' })).rejects.toThrow(/Jira settings are incomplete/);
    expect(f.calls).toHaveLength(0);
  });
});

describe('deleting issues', () => {
  const filed = (id: string, key: string) => note(id, { status: 'draft', extensions: { jira: { key, url: `https://acme.atlassian.net/browse/${key}`, attachments: 'done' }, links: { jira: `https://acme.atlassian.net/browse/${key}` } } });
  const ctx = { toMarkdown, config: CONFIG as Record<string, unknown> };

  it('deletes each issue once, and counts one already gone as deleted', async () => {
    const j = fakeJira({
      'DELETE /rest/api/3/issue/KEY': (c) => (c.url.endsWith('SHOP-9') ? { status: 404, body: { errorMessages: ['Issue does not exist'] } } : { status: 204 }),
    });
    const r = await jira({ fetch: j.fetch }).unfile!([filed('a', 'SHOP-142'), filed('b', 'SHOP-142'), filed('c', 'SHOP-9'), note('d')], ctx);
    expect(j.calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual(['DELETE /rest/api/3/issue/SHOP-142', 'DELETE /rest/api/3/issue/SHOP-9']);
    expect(j.calls[0]!.credentials).toBe('omit');
    expect(r.ok).toBe(true);
    expect(r.results!.map((x) => [x.id, x.ok]).sort()).toEqual([['a', true], ['b', true], ['c', true], ['d', true]]);
    expect(r.message).toBe('Deleted 2 Jira issues: SHOP-142, SHOP-9 in Jira.');
  });

  it('keeps the note when Jira refuses, and says which permission is missing', async () => {
    const j = fakeJira({ 'DELETE /rest/api/3/issue/KEY': () => ({ status: 403, body: { errorMessages: ['You do not have permission to delete issues in this project.'] } }) });
    const r = await jira({ fetch: j.fetch }).unfile!([filed('a', 'SHOP-142')], ctx);
    expect(r.ok).toBe(false);
    expect(r.results).toEqual([{ id: 'a', ok: false, message: expect.stringContaining('Delete issues permission') }]);
    expect(r.message).toContain("Jira didn't let you delete SHOP-142");
  });

  it('reports incomplete settings without calling Jira', async () => {
    const j = fakeJira();
    const r = await jira({ fetch: j.fetch }).unfile!([filed('a', 'SHOP-142')], { toMarkdown, config: { site: CONFIG.site } });
    expect(r.ok).toBe(false);
    expect(j.calls).toHaveLength(0);
  });
});

describe('team notes: pick and release', () => {
  const ME = { accountId: 'me-1', displayName: 'Jo Tester' };
  const ADA = { accountId: 'ada-1', displayName: 'Ada Lovelace' };
  const cat = (key: 'new' | 'indeterminate' | 'done', name: string) => ({ name, statusCategory: { key } });
  const TRANSITIONS = { transitions: [
    { id: '11', name: 'Back to do', to: cat('new', 'To Do') },
    { id: '21', name: 'Start', to: cat('indeterminate', 'In Progress') },
    { id: '31', name: 'Finish', to: cat('done', 'Done') },
  ] };
  const change = (from: string | null, to: string | null, toString?: string) => ({ items: [{ field: 'assignee', fieldId: 'assignee', from, to, toString }] });

  it('picks an open, unassigned issue: assigns it to the user and leaves its status', async () => {
    const f = fakeJira({
      'GET /rest/api/3/myself': () => ({ body: ME }),
      'GET /rest/api/3/issue/KEY': () => ({ body: { key: 'SHOP-142', fields: { status: cat('new', 'To Do'), assignee: null } } }),
      'PUT /rest/api/3/issue/KEY/assignee': () => ({ status: 204 }),
      'GET /rest/api/3/issue/KEY/changelog': () => ({ body: { values: [change(null, 'me-1', 'Jo Tester')], total: 1 } }),
    });
    const r = await jira({ fetch: f.fetch }).pick(CONFIG, 'SHOP-142');
    expect(r).toEqual({ ok: true, message: 'You picked SHOP-142.' });
    const put = f.calls.find((c) => c.method === 'PUT')!;
    expect(JSON.parse(String(put.body))).toEqual({ accountId: 'me-1' });
    expect(f.calls.some((c) => c.url.includes('/transitions'))).toBe(false);
  });

  it("checks Jira first: an issue someone already has, or one that's done, is left alone", async () => {
    for (const fields of [{ status: cat('indeterminate', 'In Progress'), assignee: ADA }, { status: cat('done', 'Done'), assignee: null }]) {
      const f = fakeJira({
        'GET /rest/api/3/myself': () => ({ body: ME }),
        'GET /rest/api/3/issue/KEY': () => ({ body: { key: 'SHOP-142', fields } }),
      });
      const r = await jira({ fetch: f.fetch }).pick(CONFIG, 'SHOP-142');
      expect(r.ok).toBe(false);
      expect(r.message).toBe(fields.assignee ? 'Ada Lovelace already picked SHOP-142.' : 'SHOP-142 is already Done.');
      expect(f.calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
    }
  });

  it('of two picks at once, the first keeps the issue: the second gives it back', async () => {
    // Both read it unassigned; Ada's assignment landed first, then ours overwrote it.
    const f = fakeJira({
      'GET /rest/api/3/myself': () => ({ body: ME }),
      'GET /rest/api/3/issue/KEY': () => ({ body: { key: 'SHOP-142', fields: { status: cat('new', 'To Do'), assignee: null } } }),
      'PUT /rest/api/3/issue/KEY/assignee': () => ({ status: 204 }),
      'GET /rest/api/3/issue/KEY/changelog': () => ({ body: { values: [change(null, 'ada-1', 'Ada Lovelace'), change('ada-1', 'me-1', 'Jo Tester')], total: 2 } }),
    });
    const r = await jira({ fetch: f.fetch }).pick(CONFIG, 'SHOP-142');
    expect(r).toEqual({ ok: false, message: 'Ada Lovelace picked SHOP-142 just before you.' });
    const puts = f.calls.filter((c) => c.method === 'PUT').map((c) => JSON.parse(String(c.body)));
    expect(puts).toEqual([{ accountId: 'me-1' }, { accountId: 'ada-1' }]);
    expect(f.calls.some((c) => c.url.includes('/transitions'))).toBe(false);

    // Ada's side of the same race: her assignment was the first from nobody, so she keeps it.
    const g = fakeJira({
      'GET /rest/api/3/myself': () => ({ body: ADA }),
      'GET /rest/api/3/issue/KEY': () => ({ body: { key: 'SHOP-142', fields: { status: cat('new', 'To Do'), assignee: null } } }),
      'PUT /rest/api/3/issue/KEY/assignee': () => ({ status: 204 }),
      'GET /rest/api/3/issue/KEY/changelog': () => ({ body: { values: [change(null, 'ada-1', 'Ada Lovelace'), change('ada-1', 'me-1', 'Jo Tester')], total: 2 } }),
    });
    expect((await jira({ fetch: g.fetch }).pick(CONFIG, 'SHOP-142')).ok).toBe(true);
  });

  it('releases only the user\'s own issue: unassigns it and moves it back to To Do', async () => {
    const f = fakeJira({
      'GET /rest/api/3/myself': () => ({ body: ME }),
      'GET /rest/api/3/issue/KEY': () => ({ body: { key: 'SHOP-142', fields: { status: cat('indeterminate', 'In Progress'), assignee: ME } } }),
      'PUT /rest/api/3/issue/KEY/assignee': () => ({ status: 204 }),
      'GET /rest/api/3/issue/KEY/transitions': () => ({ body: TRANSITIONS }),
      'POST /rest/api/3/issue/KEY/transitions': () => ({ status: 204 }),
    });
    const r = await jira({ fetch: f.fetch }).release(CONFIG, 'SHOP-142');
    expect(r).toEqual({ ok: true, message: 'You released SHOP-142 and moved it back to To Do. Anyone on the team can pick it now.' });
    expect(JSON.parse(String(f.calls.find((c) => c.method === 'PUT')!.body))).toEqual({ accountId: null });
    expect(JSON.parse(String(f.calls.find((c) => c.method === 'POST')!.body))).toEqual({ transition: { id: '11' } });

    const g = fakeJira({
      'GET /rest/api/3/myself': () => ({ body: ME }),
      'GET /rest/api/3/issue/KEY': () => ({ body: { key: 'SHOP-142', fields: { status: cat('indeterminate', 'In Progress'), assignee: ADA } } }),
    });
    expect(await jira({ fetch: g.fetch }).release(CONFIG, 'SHOP-142')).toEqual({ ok: false, message: "SHOP-142 is Ada Lovelace's now, not yours." });
  });

  describe('the tester/developer flow', () => {
    const FLOW = { transitions: [
      { id: '11', name: 'Back to do', to: cat('new', 'To Do') },
      { id: '41', name: 'Deployed', to: cat('indeterminate', 'In Review') },
      { id: '21', name: 'Start', to: cat('indeterminate', 'In Progress') },
      { id: '31', name: 'Finish', to: cat('done', 'Done') },
    ] };
    const issue = (status: ReturnType<typeof cat>, assignee: typeof ME | null, reporter: typeof ME) => fakeJira({
      'GET /rest/api/3/myself': () => ({ body: ME }),
      'GET /rest/api/3/issue/KEY': () => ({ body: { key: 'SHOP-142', fields: { status, assignee, reporter } } }),
      'GET /rest/api/3/issue/KEY/transitions': () => ({ body: FLOW }),
      'POST /rest/api/3/issue/KEY/transitions': () => ({ status: 204 }),
      'POST /rest/api/3/issue/KEY/comment': () => ({ status: 201, body: {} }),
    });
    const moved = (f: ReturnType<typeof fakeJira>) => f.calls.filter((c) => c.url.endsWith('/transitions') && c.method === 'POST').map((c) => (JSON.parse(String(c.body)) as { transition: { id: string } }).transition.id);

    it('start: the assignee moves To Do to In Progress, never to the review status', async () => {
      const f = issue(cat('new', 'To Do'), ME, ADA);
      expect(await jira({ fetch: f.fetch }).start(CONFIG, 'SHOP-142')).toEqual({ ok: true, message: 'SHOP-142 is In Progress now.' });
      expect(moved(f)).toEqual(['21']);
      const g = issue(cat('indeterminate', 'In Progress'), ME, ADA);
      expect((await jira({ fetch: g.fetch }).start(CONFIG, 'SHOP-142')).ok).toBe(true);
      expect(moved(g)).toEqual([]);
    });

    it('review: only the assignee, to the status named like review, or the one set in settings', async () => {
      const f = issue(cat('indeterminate', 'In Progress'), ME, ADA);
      expect(await jira({ fetch: f.fetch }).review(CONFIG, 'SHOP-142')).toEqual({ ok: true, message: 'SHOP-142 is In Review now: its reporter can check the fix.' });
      expect(moved(f)).toEqual(['41']);
      const g = issue(cat('indeterminate', 'In Progress'), ADA, ME);
      expect(await jira({ fetch: g.fetch }).review(CONFIG, 'SHOP-142')).toEqual({ ok: false, message: "SHOP-142 isn't assigned to you: Ada Lovelace has it." });
      // A project whose review status has another name: none found, so it says where to set it.
      const h = issue(cat('indeterminate', 'In Progress'), ME, ADA);
      const r = await jira({ fetch: h.fetch }).review({ ...CONFIG, reviewStatus: 'Ready for QA' }, 'SHOP-142');
      expect(r.ok).toBe(false);
      expect(r.message).toMatch(/no move to Ready for QA from In Progress\. Choose the review status/);
    });

    it('resolve: only the reporter, straight from In Progress too', async () => {
      const f = issue(cat('indeterminate', 'In Progress'), ADA, ME);
      expect(await jira({ fetch: f.fetch }).resolve(CONFIG, 'SHOP-142')).toEqual({ ok: true, message: 'SHOP-142 is Done.' });
      expect(moved(f)).toEqual(['31']);
      const g = issue(cat('indeterminate', 'In Review'), ME, ADA);
      expect(await jira({ fetch: g.fetch }).resolve(CONFIG, 'SHOP-142')).toEqual({ ok: false, message: 'Only Ada Lovelace can resolve SHOP-142.' });
    });

    it('reopen: the reporter comments why and it goes back to In Progress, same assignee', async () => {
      const f = issue(cat('indeterminate', 'In Review'), ADA, ME);
      expect(await jira({ fetch: f.fetch }).reopen(CONFIG, 'SHOP-142', 'Still 40px on iPhone')).toEqual({ ok: true, message: 'SHOP-142 is back in In Progress, with your reason as a comment.' });
      expect(moved(f)).toEqual(['21']);
      expect(JSON.stringify(JSON.parse(String(f.calls.find((c) => c.url.endsWith('/comment'))!.body)))).toContain('Not fixed: Still 40px on iPhone');
      expect(f.calls.some((c) => c.url.endsWith('/assignee'))).toBe(false);
      // Not in review yet: nothing to send back.
      const g = issue(cat('indeterminate', 'In Progress'), ADA, ME);
      expect((await jira({ fetch: g.fetch }).reopen(CONFIG, 'SHOP-142', 'x')).ok).toBe(false);
      expect(g.calls.some((c) => c.url.endsWith('/comment'))).toBe(false);
    });

    it('reopen with a screenshot: attaches it before the comment, which names it', async () => {
      const f = issue(cat('indeterminate', 'In Review'), ADA, ME);
      const r = await jira({ fetch: f.fetch }).reopen(CONFIG, 'SHOP-142', 'Still 40px', PNG);
      expect(r).toEqual({ ok: true, message: 'SHOP-142 is back in In Progress, with your reason and a screenshot as a comment.' });
      const upload = f.calls.findIndex((c) => c.url.endsWith('/attachments'));
      const comment = f.calls.findIndex((c) => c.url.endsWith('/comment'));
      expect(upload).toBeGreaterThan(-1);
      expect(upload).toBeLessThan(comment);
      const name = ((f.calls[upload]!.body as FormData).get('file') as File).name;
      expect(name).toMatch(/^not-fixed-\d{4}-\d{2}-\d{2}-\d{4}\.png$/);
      expect(String(f.calls[comment]!.body)).toContain(`Screenshot of the page now: ${name} (attached).`);
      expect(moved(f)).toEqual(['21']);
    });
  });

  it('lists open issues that are free, or the user\'s as assignee or reporter, and says which', async () => {
    const n = note('n1');
    const f = fakeJira({
      'GET /rest/api/3/myself': () => ({ body: ME }),
      'POST /rest/api/3/search/jql': () => ({ body: { issues: [
        { key: 'SHOP-150', fields: { status: cat('new', 'To Do'), assignee: null, reporter: ADA }, properties: { 'agentic-ui': { notes: [n] } } },
        { key: 'SHOP-151', fields: { status: cat('indeterminate', 'In Progress'), assignee: ME, reporter: ADA }, properties: { 'agentic-ui': { notes: [{ ...n, id: 'n2' }] } } },
      ] } }),
    });
    const notes = await jira({ fetch: f.fetch }).teamNotes(CONFIG, 'https://staging.example.com');
    const jql = (JSON.parse(String(f.calls.find((c) => c.method === 'POST')!.body)) as { jql: string }).jql;
    expect(jql).toContain('AND (assignee is EMPTY OR assignee = currentUser() OR reporter = currentUser())');
    expect(notes.map((t) => [t.key, t.source, t.assignee?.name ?? null, t.yours, t.stage])).toEqual([
      ['SHOP-150', 'jira', null, { assignee: false, reporter: false }, 'todo'],
      ['SHOP-151', 'jira', 'Jo Tester', { assignee: true, reporter: false }, 'progress'],
    ]);
  });
});

describe('note menu: status and screenshot', () => {
  const ADA = { accountId: 'ada-1', displayName: 'Ada Lovelace' };
  const cat = (key: 'new' | 'indeterminate' | 'done', name: string) => ({ name, statusCategory: { key } });
  const FLOW = { transitions: [
    { id: '11', name: 'Back to do', to: cat('new', 'To Do') },
    { id: '21', name: 'Start', to: cat('indeterminate', 'In Progress') },
    { id: '41', name: 'Deployed', to: cat('indeterminate', 'In Review') },
    { id: '31', name: 'Finish', to: cat('done', 'Done') },
  ] };
  const routes = {
    'GET /rest/api/3/issue/KEY': () => ({ body: { key: 'SHOP-142', fields: { status: cat('indeterminate', 'In Progress'), assignee: null, reporter: ADA } } }),
    'GET /rest/api/3/issue/KEY/transitions': () => ({ body: FLOW }),
    'POST /rest/api/3/issue/KEY/transitions': () => ({ status: 204 }),
  };

  it('lists the statuses the issue can move to, without the one it is in, each with its stage', async () => {
    const f = fakeJira(routes);
    expect(await jira({ fetch: f.fetch }).statuses(CONFIG, 'SHOP-142')).toEqual({ ok: true, current: 'In Progress', options: [
      { id: '11', name: 'To Do', stage: 'todo' },
      { id: '41', name: 'In Review', stage: 'review' },
      { id: '31', name: 'Done', stage: 'done' },
    ] });
  });

  it('moves the issue with the chosen transition, and says so when it is gone', async () => {
    const f = fakeJira(routes);
    expect(await jira({ fetch: f.fetch }).setStatus(CONFIG, 'SHOP-142', '41')).toEqual({ ok: true, message: 'SHOP-142 is In Review now.' });
    const posted = f.calls.filter((c) => c.method === 'POST').map((c) => JSON.parse(String(c.body)));
    expect(posted).toEqual([{ transition: { id: '41' } }]);
    const g = fakeJira(routes);
    expect((await jira({ fetch: g.fetch }).setStatus(CONFIG, 'SHOP-142', '99')).message).toContain('Open the menu again');
    expect(g.calls.some((c) => c.method === 'POST')).toBe(false);
  });

  const filed = (extra: Partial<Annotation> = {}) => note('a', { status: 'draft', extensions: { jira: { key: 'SHOP-142', url: 'https://acme.atlassian.net/browse/SHOP-142', attachments: 'done' }, links: { jira: 'https://acme.atlassian.net/browse/SHOP-142' } }, ...extra });
  const attached = { 'GET /rest/api/3/issue/KEY': () => ({ body: { fields: { attachment: [{ id: '7', filename: 'screenshot.png' }, { id: '8', filename: 'annotation.json' }, { id: '9', filename: 'design.png' }] } } }) };
  const ctx = { toMarkdown, config: CONFIG as Record<string, unknown> };

  it('update screenshot: attaches the new one, then deletes only the old screenshot', async () => {
    const f = fakeJira({ ...attached, 'DELETE /rest/api/3/attachment/7': () => ({ status: 204 }) });
    const r = await jira({ fetch: f.fetch }).reshoot!(filed({ screenshot: { dataUrl: PNG, rect: { x: 0, y: 0, width: 1, height: 1 } } }), ctx);
    expect(r).toMatchObject({ ok: true, message: 'Updated the screenshot on SHOP-142.' });
    expect(f.calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      'GET /rest/api/3/issue/SHOP-142', 'POST /rest/api/3/issue/SHOP-142/attachments', 'DELETE /rest/api/3/attachment/7',
    ]);
    const form = f.calls[1]!.body as FormData;
    expect(form.getAll('file').map((x) => (x as File).name)).toEqual(['screenshot.png']);
  });

  it('a note with several screenshots: attaches them all as screenshot, screenshot-2…, and deletes every old one', async () => {
    const f = fakeJira({
      'GET /rest/api/3/issue/KEY': () => ({ body: { fields: { attachment: [{ id: '7', filename: 'screenshot.png' }, { id: '6', filename: 'screenshot-2.png' }, { id: '8', filename: 'annotation.json' }] } } }),
      'DELETE /rest/api/3/attachment/7': () => ({ status: 204 }),
      'DELETE /rest/api/3/attachment/6': () => ({ status: 204 }),
    });
    const shot = { dataUrl: PNG, rect: { x: 0, y: 0, width: 1, height: 1 } };
    const r = await jira({ fetch: f.fetch }).reshoot!(filed({ screenshot: shot, moreScreenshots: [shot, shot] }), ctx);
    expect(r.ok).toBe(true);
    expect((f.calls[1]!.body as FormData).getAll('file').map((x) => (x as File).name)).toEqual(['screenshot.png', 'screenshot-2.png', 'screenshot-3.png']);
    expect(f.calls.filter((c) => c.method === 'DELETE').map((c) => new URL(c.url).pathname)).toEqual(['/rest/api/3/attachment/7', '/rest/api/3/attachment/6']);
  });

  it('remove screenshot: deletes it and attaches nothing', async () => {
    const f = fakeJira({ ...attached, 'DELETE /rest/api/3/attachment/7': () => ({ status: 204 }) });
    const r = await jira({ fetch: f.fetch }).reshoot!(filed({ screenshot: undefined }), ctx);
    expect(r).toMatchObject({ ok: true, message: 'Removed the screenshot from SHOP-142.' });
    expect(f.calls.map((c) => c.method)).toEqual(['GET', 'DELETE']);
  });
});
