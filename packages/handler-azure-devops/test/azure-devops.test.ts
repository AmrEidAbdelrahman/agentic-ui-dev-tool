import { describe, expect, it } from 'vitest';
import { toMarkdown, type Annotation, type AnnotationResult, type FlowIssue } from '@agentic-ui/core';
import {
  azureDevOps, descriptionFor, markdownToHtml, notesFromDescription, orgBase, REPRO_STEPS, tagsFor, type AzureDevOpsConfig, type AzureDevOpsLink,
} from '../src/index.js';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function note(id: string, extra: Partial<Annotation> = {}): Annotation {
  return {
    schemaVersion: 1, id, createdAt: '2026-11-12T10:00:00.000Z', comment: 'Make this <button> full width on mobile', status: 'draft',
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

const CONFIG: Partial<AzureDevOpsConfig> = { org: 'https://dev.azure.com/acme/', token: 'pat', project: 'Shop App', workItemType: 'Bug' };
const ctx = (config: Record<string, unknown> = {}) => ({ toMarkdown, config: { ...CONFIG, ...config } });

interface Call { method: string; url: string; path: string; headers: Record<string, string>; body: unknown; credentials?: RequestCredentials }
type Route = (c: Call, n: number) => { status?: number; body?: unknown; headers?: Record<string, string>; raw?: string } | undefined;

/** A fake Azure DevOps: records calls and answers from a route table keyed by "METHOD /path". */
function fakeAdo(routes: Record<string, Route> = {}, fields: Array<{ referenceName: string; name: string; alwaysRequired?: boolean; defaultValue?: unknown }> = [{ referenceName: REPRO_STEPS, name: 'Repro Steps' }]) {
  const calls: Call[] = [];
  const counts = new Map<string, number>();
  let item = 1233;
  let file = 0;
  const fakeFetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const path = decodeURIComponent(new URL(url).pathname);
    const c: Call = { method: init.method ?? 'GET', url, path, headers: init.headers as Record<string, string>, body: init.body, credentials: init.credentials };
    calls.push(c);
    const key = `${c.method} ${path.replace(/\/workitems\/\d+$/, '/workitems/ID')}`;
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    let res = routes[key]?.(c, n);
    if (!res && key === 'POST /acme/Shop App/_apis/wit/workitems/$Bug') res = { body: { id: ++item } };
    if (!res && key === 'POST /acme/Shop App/_apis/wit/attachments') res = { body: { id: `f${++file}`, url: `https://dev.azure.com/acme/_apis/wit/attachments/f${file}` } };
    if (!res && key === 'PATCH /acme/_apis/wit/workitems/ID') res = { body: { id: 1 } };
    if (!res && key === 'GET /acme/Shop App/_apis/wit/workitemtypes/Bug/fields') res = { body: { value: fields } };
    res ??= { status: 404, body: { message: 'not found' } };
    return new Response(res.raw ?? (res.body === undefined ? null : JSON.stringify(res.body)), { status: res.status ?? 200, headers: res.headers ?? {} });
  }) as typeof fetch;
  return { calls, fetch: fakeFetch };
}

const ops = (c: Call) => JSON.parse(String(c.body)) as Array<{ op: string; path: string; value: unknown }>;
const field = (c: Call, name: string) => ops(c).find((o) => o.path === `/fields/${name}`)?.value;
const creates = (calls: Call[]) => calls.filter((c) => c.method === 'POST' && c.path.includes('/_apis/wit/workitems/$'));

describe('work item content', () => {
  it('normalizes the organization URL', () => {
    expect(orgBase('https://dev.azure.com/acme/')).toBe('https://dev.azure.com/acme');
    expect(orgBase('https://dev.azure.com/acme/Shop/_workitems')).toBe('https://dev.azure.com/acme');
    expect(orgBase('https://acme.visualstudio.com/')).toBe('https://acme.visualstudio.com');
    expect(() => orgBase('https://dev.azure.com/')).toThrow(/organization/);
  });

  it('adds the environment tag and drops separators', () => {
    expect(tagsFor({ tags: 'agentic-ui, ui polish;x' }, 'staging')).toEqual(['agentic-ui', 'ui polish x', 'staging']);
  });

  it('writes escaped comment, details and the agent JSON as HTML', () => {
    const d = descriptionFor([note('a')]);
    expect(d.startsWith('<p>Make this &lt;button&gt; full width on mobile</p>')).toBe(true);
    expect(d).toContain('Environment: staging, build 4f2c9e1');
    expect(d).toContain('<a href="https://staging.example.com/orders">');
    expect(d).toContain('<h3>Agent context (annotation.json)</h3><pre><code>');
    expect(d).not.toContain('<button>');
    expect(notesFromDescription(d).map((a) => a.id)).toEqual(['a']);
    expect(notesFromDescription(descriptionFor([note('a'), note('b')])).map((a) => a.id)).toEqual(['a', 'b']);
  });

  it('converts the markdown subset to HTML', () => {
    expect(markdownToHtml('### Title\nA: 1\nB: 2\n- x\n- y\n```\n<a>\n```')).toBe('<h3>Title</h3><p>A: 1<br>B: 2</p><ul><li>x</li><li>y</li></ul><pre><code>&lt;a&gt;</code></pre>');
  });
});

describe('sending', () => {
  it('creates one work item per note with PAT auth, no cookies, Repro Steps for bugs, and attachments', async () => {
    const ado = fakeAdo();
    const h = azureDevOps({ fetch: ado.fetch, retryDelayMs: 0 });
    const saved: AnnotationResult[] = [];
    const r = await h.send([note('a'), note('b')], { ...ctx({ areaPath: 'Shop App\\Web', tags: 'agentic-ui' }), onResult: (x) => { saved.push(structuredClone(x)); } });
    expect(r.ok).toBe(true);
    expect(r.message).toBe('Filed 2 work items: #1234, #1235.');
    const [first] = creates(ado.calls);
    expect(first!.headers.authorization).toBe(`Basic ${btoa(':pat')}`);
    expect(first!.headers['content-type']).toBe('application/json-patch+json');
    expect(first!.credentials).toBe('omit');
    expect(field(first!, 'System.Title')).toBe('[UI] "Apply filters": Make this <button> full width on mobile');
    expect(String(field(first!, REPRO_STEPS))).toContain('Agent context');
    expect(field(first!, 'System.Description')).toBeUndefined();
    expect(field(first!, 'System.Tags')).toBe('agentic-ui; staging');
    expect(field(first!, 'System.AreaPath')).toBe('Shop App\\Web');
    const uploads = ado.calls.filter((c) => c.path.endsWith('/_apis/wit/attachments'));
    expect(uploads.map((c) => new URL(c.url).searchParams.get('fileName'))).toEqual(['screenshot.png', 'annotation.json', 'screenshot.png', 'annotation.json']);
    const link = ado.calls.find((c) => c.method === 'PATCH')!;
    expect(ops(link).map((o) => (o.value as { rel: string }).rel)).toEqual(['AttachedFile', 'AttachedFile']);
    expect(r.results![0]!.link).toBe('https://dev.azure.com/acme/Shop%20App/_workitems/edit/1234');
    // Saved as pending before the uploads, then done.
    expect((saved[0]!.extensions!.azureDevOps as AzureDevOpsLink).attachments).toBe('pending');
    expect((r.results![0]!.extensions!.azureDevOps as AzureDevOpsLink)).toEqual({ id: 1234, url: r.results![0]!.link, attachments: 'done' });
  });

  it('uses Description for types without Repro Steps, and files a batch as one item', async () => {
    const ado = fakeAdo({}, [{ referenceName: 'System.Description', name: 'Description' }]);
    const r = await azureDevOps({ fetch: ado.fetch }).send([note('a'), note('b')], ctx({ perBatch: true }));
    expect(r.message).toBe('Filed 1 work item: #1234.');
    const [c] = creates(ado.calls);
    expect(creates(ado.calls)).toHaveLength(1);
    expect(field(c!, 'System.Title')).toBe('[UI] 2 notes on /orders');
    expect(String(field(c!, 'System.Description'))).toContain('<h3>1. Make this &lt;button&gt;');
  });

  it('never creates a second work item for a note that already has one', async () => {
    const ado = fakeAdo();
    const link: AzureDevOpsLink = { id: 9, url: 'https://dev.azure.com/acme/Shop/_workitems/edit/9', attachments: 'done' };
    const r = await azureDevOps({ fetch: ado.fetch }).send([note('a', { extensions: { azureDevOps: link } })], ctx());
    expect(r.ok).toBe(true);
    expect(creates(ado.calls)).toHaveLength(0);
  });

  it('keeps the work item when attachments keep failing, and can retry later', async () => {
    let fail = true;
    const ado = fakeAdo({ 'POST /acme/Shop App/_apis/wit/attachments': () => (fail ? { status: 500, body: { message: 'boom' } } : undefined) });
    const h = azureDevOps({ fetch: ado.fetch, retryDelayMs: 0 });
    const r = await h.send([note('a')], ctx());
    expect(r.ok).toBe(true);
    expect(r.message).toContain("couldn't get the screenshot attached");
    const filed = { ...note('a'), extensions: r.results![0]!.extensions };
    expect((filed.extensions!.azureDevOps as AzureDevOpsLink).attachments).toBe('failed');
    fail = false;
    const again = await h.retryAttachments(filed, { ...CONFIG });
    expect((again.extensions!.azureDevOps as AzureDevOpsLink).attachments).toBe('done');
    expect(creates(ado.calls)).toHaveLength(1);
  });

  it('assigns the note\'s choice over the default, including Unassigned', async () => {
    const ado = fakeAdo();
    const h = azureDevOps({ fetch: ado.fetch });
    await h.send([note('a')], ctx({ assignee: 'lead@example.com' }));
    await h.send([note('b', { extensions: { azureDevOpsAssignee: { uniqueName: 'ada@example.com' } } })], ctx({ assignee: 'lead@example.com' }));
    await h.send([note('c', { extensions: { azureDevOpsAssignee: { uniqueName: '' } } })], ctx({ assignee: 'lead@example.com' }));
    expect(creates(ado.calls).map((c) => field(c, 'System.AssignedTo'))).toEqual(['lead@example.com', 'ada@example.com', undefined]);
  });

  it('asks for a new token on 401 and on the sign-in page', async () => {
    for (const res of [{ status: 401 }, { status: 203, raw: '<html>Sign in</html>' }]) {
      const ado = fakeAdo({ 'POST /acme/Shop App/_apis/wit/workitems/$Bug': () => res });
      const r = await azureDevOps({ fetch: ado.fetch }).send([note('a')], ctx());
      expect(r.ok).toBe(false);
      expect(r.fix).toBe('settings');
      expect(r.fields).toEqual(['token']);
      expect(r.message).toContain('https://dev.azure.com/acme/_usersSettings/tokens');
    }
  });

  it('points at required fields and the assignee on rule errors, and stops at the first failure', async () => {
    const ado = fakeAdo({ 'POST /acme/Shop App/_apis/wit/workitems/$Bug': (_c, n) => (n === 2 ? { status: 400, body: { message: 'TF401320: Rule Error for field Team. Error code: Required.' } } : undefined) });
    const r = await azureDevOps({ fetch: ado.fetch }).send([note('a'), note('b'), note('c')], ctx());
    expect(r.ok).toBe(false);
    expect(r.fields).toEqual(['fieldValues']);
    expect(r.message).toMatch(/^Created 1 of 3 work items, then: /);
    expect(r.results!.map((x) => x.ok)).toEqual([true, false, false]);
    const who = fakeAdo({ 'POST /acme/Shop App/_apis/wit/workitems/$Bug': () => ({ status: 400, body: { message: "The identity value 'x' for field 'Assigned To' is an unknown identity." } }) });
    expect((await azureDevOps({ fetch: who.fetch }).send([note('a')], ctx())).fields).toEqual(['assignee']);
  });

  it('sends required field values from settings', async () => {
    const ado = fakeAdo();
    await azureDevOps({ fetch: ado.fetch }).send([note('a')], ctx({ fieldValues: JSON.stringify({ 'Custom.Team': 'Web', 'Custom.Points': '3', 'Custom.Empty': '' }) }));
    const [c] = creates(ado.calls);
    expect(field(c!, 'Custom.Team')).toBe('Web');
    expect(field(c!, 'Custom.Points')).toBe('3');
    expect(ops(c!).some((o) => o.path === '/fields/Custom.Empty')).toBe(false);
  });

  it('names missing settings without calling Azure DevOps', async () => {
    const ado = fakeAdo();
    const r = await azureDevOps({ fetch: ado.fetch }).send([note('a')], { toMarkdown, config: { org: 'https://dev.azure.com/acme', token: 'pat' } });
    expect(r.ok).toBe(false);
    expect(r.fields).toEqual(expect.arrayContaining(['project', 'workItemType']));
    expect(ado.calls).toHaveLength(0);
  });
});

describe('setup', () => {
  it('connects and names the account', async () => {
    const ado = fakeAdo({
      'GET /acme/_apis/connectionData': () => ({ body: { authenticatedUser: { providerDisplayName: 'Ada Lovelace', descriptor: 'Microsoft.IdentityModel.Claims.ClaimsIdentity;x' } } }),
      'GET /acme/_apis/projects': () => ({ body: { value: [] } }),
    });
    const r = await azureDevOps({ fetch: ado.fetch }).checkConfig!({ ...CONFIG });
    expect(r).toEqual({ ok: true, message: 'Connected as Ada Lovelace.' });
    expect(ado.calls[0]!.headers['x-tfs-fedauthredirect']).toBe('Suppress');
  });

  it('explains a rejected token and missing fields', async () => {
    const ado = fakeAdo({ 'GET /acme/_apis/connectionData': () => ({ status: 401 }) });
    const h = azureDevOps({ fetch: ado.fetch });
    expect((await h.checkConfig!({ ...CONFIG })).message).toContain('rejected the personal access token');
    expect((await h.checkConfig!({ org: 'https://dev.azure.com/acme' })).message).toBe('Fill in Personal access token first.');
  });

  it('lists projects across pages, visible work item types, area paths, people and required fields', async () => {
    const ado = fakeAdo({
      'GET /acme/_apis/projects': (c) => (new URL(c.url).searchParams.get('continuationToken')
        ? { body: { value: [{ name: 'Admin' }] } }
        : { body: { value: [{ name: 'Shop App' }] }, headers: { 'x-ms-continuationtoken': 'next' } }),
      'GET /acme/Shop App/_apis/wit/workitemtypes': () => ({ body: { value: [{ name: 'Bug' }, { name: 'Task' }, { name: 'Test Case' }, { name: 'Old', isDisabled: true }] } }),
      'GET /acme/Shop App/_apis/wit/workitemtypecategories': () => ({ body: { value: [{ referenceName: 'Microsoft.HiddenCategory', workItemTypes: [{ name: 'Test Case' }] }] } }),
      'GET /acme/Shop App/_apis/wit/classificationnodes/areas': () => ({ body: { name: 'Shop App', children: [{ name: 'Web', children: [{ name: 'Checkout' }] }] } }),
      'GET /acme/_apis/projects/Shop App/teams': () => ({ body: { value: [{ id: 't1' }, { id: 't2' }] } }),
      'GET /acme/_apis/projects/Shop App/teams/t1/members': () => ({ body: { value: [{ identity: { displayName: 'Zed', uniqueName: 'zed@example.com' } }, { identity: { displayName: 'Admins', uniqueName: 'admins', isContainer: true } }] } }),
      'GET /acme/_apis/projects/Shop App/teams/t2/members': () => ({ body: { value: [{ identity: { displayName: 'Ada', uniqueName: 'ada@example.com' } }, { identity: { displayName: 'Zed', uniqueName: 'zed@example.com' } }] } }),
    }, [
      { referenceName: 'System.Title', name: 'Title', alwaysRequired: true },
      { referenceName: 'System.State', name: 'State', alwaysRequired: true, defaultValue: 'New' },
      { referenceName: 'Custom.Team', name: 'Team', alwaysRequired: true },
      { referenceName: 'Custom.Optional', name: 'Optional' },
    ]);
    const h = azureDevOps({ fetch: ado.fetch });
    expect(await h.configOptions!('project', { ...CONFIG })).toEqual([{ value: 'Admin', label: 'Admin' }, { value: 'Shop App', label: 'Shop App' }]);
    expect((await h.configOptions!('workItemType', { ...CONFIG })).map((o) => o.value)).toEqual(['Bug', 'Task']);
    expect((await h.configOptions!('areaPath', { ...CONFIG })).map((o) => o.value)).toEqual(['Shop App', 'Shop App\\Web', 'Shop App\\Web\\Checkout']);
    expect(await h.configOptions!('assignee', { ...CONFIG })).toEqual([{ value: 'ada@example.com', label: 'Ada' }, { value: 'zed@example.com', label: 'Zed' }]);
    expect(await h.configOptions!('fieldValues', { ...CONFIG })).toEqual([{ value: 'Custom.Team', label: 'Team' }]);
  });
});

describe('flows', () => {
  const flow = (extra: Partial<FlowIssue> = {}): FlowIssue => ({
    title: 'Checkout breaks', description: 'Add to cart, then pay.', video: new Blob([new Uint8Array(10)], { type: 'video/mp4' }), fileName: 'flow-2026-11-12.mp4',
    page: { url: 'https://staging.example.com/cart', title: 'Cart' }, startedAt: '2026-11-12T10:00:00.000Z', durationMs: 65_000,
    size: { width: 1280, height: 720 }, env: 'staging',
    steps: [note('s1', { flow: { id: 'f', step: 1, t: 3000 } })],
    events: [{ kind: 'error', message: 'TypeError: x is undefined', t: 4000, count: 2 }], counts: { error: 2, warning: 0, network: 0 },
    ...extra,
  });

  it('files one work item with the steps, problems and facts, then the video, step screenshots and flow.json', async () => {
    const ado = fakeAdo();
    const r = await azureDevOps({ fetch: ado.fetch }).fileFlow(flow(), { ...CONFIG });
    expect(r).toEqual({ key: '#1234', url: 'https://dev.azure.com/acme/Shop%20App/_workitems/edit/1234', attached: true, message: 'Filed work item #1234 with the video.' });
    const [c] = creates(ado.calls);
    expect(field(c!, 'System.Title')).toBe('Checkout breaks');
    const body = String(field(c!, REPRO_STEPS));
    expect(body).toContain('<h3>Steps</h3><ol><li>0:03');
    expect(body).toContain('<h3>Problems while recording: 2 errors</h3>');
    expect(body).toContain('Length: 1:05');
    const names = ado.calls.filter((x) => x.path.endsWith('/attachments')).map((x) => new URL(x.url).searchParams.get('fileName'));
    expect(names).toEqual(['flow-2026-11-12.mp4', 'step-1.png', 'flow.json']);
  });

  it('keeps the work item but says so when the video is too large to upload', async () => {
    const ado = fakeAdo();
    const big = { size: 70 * 1024 * 1024 } as Blob;
    const r = await azureDevOps({ fetch: ado.fetch }).fileFlow(flow({ video: big }), { ...CONFIG });
    expect(r.attached).toBe(false);
    expect(r.message).toContain('70.0 MB');
    expect(ado.calls.some((x) => new URL(x.url).searchParams.get('fileName')?.endsWith('.mp4'))).toBe(false);
  });

  it('throws on settings problems before creating anything', async () => {
    const ado = fakeAdo();
    await expect(azureDevOps({ fetch: ado.fetch }).fileFlow(flow(), { org: 'https://dev.azure.com/acme' })).rejects.toThrow(/incomplete/);
    expect(ado.calls).toHaveLength(0);
  });
});

describe('refile (Improve on a sent note)', () => {
  const filed = (id: string, n: number, extra: Partial<Annotation> = {}) => note(id, { extensions: { azureDevOps: { id: n, url: `https://dev.azure.com/acme/Shop/_workitems/edit/${n}`, attachments: 'done' } }, ...extra });

  it('rewrites the title, Repro Steps and severity; without a Severity field, the rest', async () => {
    const ado = fakeAdo({ 'PATCH /acme/_apis/wit/workitems/ID': (c, n) => (n === 1 ? { status: 400, body: { message: 'TF51535: Cannot find field Microsoft.VSTS.Common.Severity.' } } : { body: { id: 7 } }) });
    const a = filed('a', 7, { report: { title: 'Filter button too narrow', expected: 'Full width', trackers: { 'azure-devops': '2 - High' } } });
    const r = await azureDevOps({ fetch: ado.fetch }).refile!([a], ctx());
    expect(r).toMatchObject({ ok: true, message: 'Updated #7 in Azure DevOps.' });
    const patches = ado.calls.filter((c) => c.method === 'PATCH');
    expect(patches).toHaveLength(2);
    expect(field(patches[0]!, 'Microsoft.VSTS.Common.Severity')).toBe('2 - High');
    expect(field(patches[1]!, 'Microsoft.VSTS.Common.Severity')).toBeUndefined();
    expect(field(patches[1]!, 'System.Title')).toBe('Filter button too narrow');
    expect(String(field(patches[1]!, REPRO_STEPS))).toContain('Full width');
    expect(creates(ado.calls)).toHaveLength(0);
  });

  it('says which permission is missing when Azure DevOps refuses', async () => {
    const ado = fakeAdo({ 'PATCH /acme/_apis/wit/workitems/ID': () => ({ status: 403, body: { message: 'denied' } }) });
    const r = await azureDevOps({ fetch: ado.fetch }).refile!([filed('a', 7)], ctx());
    expect(r.ok).toBe(false);
    expect(r.message).toContain('Edit work items in this node');
  });
});

describe('deleting work items', () => {
  const filed = (id: string, n: number) => note(id, { extensions: { azureDevOps: { id: n, url: `https://dev.azure.com/acme/Shop/_workitems/edit/${n}`, attachments: 'done' } } });

  it('deletes each work item once, and counts one already gone as deleted', async () => {
    const ado = fakeAdo({
      'DELETE /acme/Shop App/_apis/wit/workitems/ID': (c) => (c.path.endsWith('/8') ? { status: 404, body: { message: 'gone' } } : { status: 200 }),
    });
    const r = await azureDevOps({ fetch: ado.fetch }).unfile!([filed('a', 7), filed('b', 7), filed('c', 8), note('d')], ctx());
    expect(r.ok).toBe(true);
    expect(r.message).toBe('Moved 2 work items (#7, #8) to the Azure DevOps Recycle Bin.');
    expect(ado.calls.filter((c) => c.method === 'DELETE')).toHaveLength(2);
    expect(r.results!.every((x) => x.ok)).toBe(true);
  });

  it('keeps the note when Azure DevOps refuses, and says which permission is missing', async () => {
    const ado = fakeAdo({ 'DELETE /acme/Shop App/_apis/wit/workitems/ID': () => ({ status: 403, body: { message: 'denied' } }) });
    const r = await azureDevOps({ fetch: ado.fetch }).unfile!([filed('a', 7)], ctx());
    expect(r.ok).toBe(false);
    expect(r.results![0]!.ok).toBe(false);
    expect(r.message).toContain('Delete and restore work items');
  });
});

describe('team work items: list, pick and release', () => {
  const ME = { id: 'g-me', displayName: 'Jo Tester', uniqueName: 'jo@example.com' };
  const ADA = { id: 'g-ada', displayName: 'Ada Lovelace', uniqueName: 'ada@example.com' };
  const STATES = { value: [
    { name: 'New', category: 'Proposed' }, { name: 'Active', category: 'InProgress' },
    { name: 'Resolved', category: 'Resolved' }, { name: 'Closed', category: 'Completed' },
  ] };
  const base = {
    'GET /acme/_apis/connectionData': () => ({ body: { authenticatedUser: { id: 'g-me', providerDisplayName: 'Jo Tester', properties: { Account: { $value: 'jo@example.com' } } } } }),
    'GET /acme/Shop App/_apis/wit/workitemtypes/Bug/states': () => ({ body: STATES }),
  };
  const item = (fields: Record<string, unknown>, rev = 7) => () => ({ body: { id: 1234, rev, fields: { 'System.WorkItemType': 'Bug', ...fields } } });

  it('picks an open, unassigned item only if unchanged since the check, and leaves its state', async () => {
    const f = fakeAdo({ ...base, 'GET /acme/_apis/wit/workitems/ID': item({ 'System.State': 'New' }) });
    const r = await azureDevOps({ fetch: f.fetch }).pick(CONFIG, 1234);
    expect(r).toEqual({ ok: true, message: 'You picked #1234.' });
    const patches = f.calls.filter((c) => c.method === 'PATCH').map(ops);
    expect(patches).toEqual([
      [{ op: 'test', path: '/rev', value: 7 }, { op: 'add', path: '/fields/System.AssignedTo', value: 'jo@example.com' }],
    ]);
  });

  it('when someone changed the item in between, says who got it and changes nothing else', async () => {
    const f = fakeAdo({
      ...base,
      'GET /acme/_apis/wit/workitems/ID': (_c, n) => item(n === 1 ? { 'System.State': 'New' } : { 'System.State': 'Active', 'System.AssignedTo': ADA }, n === 1 ? 7 : 9)(),
      'PATCH /acme/_apis/wit/workitems/ID': () => ({ status: 412, body: { message: 'TF26071: This work item has been changed by someone else since you opened it.' } }),
    });
    const r = await azureDevOps({ fetch: f.fetch }).pick(CONFIG, 1234);
    expect(r).toEqual({ ok: false, message: 'Ada Lovelace picked #1234 just before you.' });
    expect(f.calls.filter((c) => c.method === 'PATCH')).toHaveLength(1);
  });

  it("leaves alone an item someone already has, or one that's closed", async () => {
    for (const fields of [{ 'System.State': 'Active', 'System.AssignedTo': ADA }, { 'System.State': 'Resolved' }]) {
      const f = fakeAdo({ ...base, 'GET /acme/_apis/wit/workitems/ID': item(fields) });
      const r = await azureDevOps({ fetch: f.fetch }).pick(CONFIG, 1234);
      expect(r).toEqual({ ok: false, message: fields['System.AssignedTo'] ? 'Ada Lovelace already picked #1234.' : '#1234 is already Resolved.' });
      expect(f.calls.filter((c) => c.method === 'PATCH')).toHaveLength(0);
    }
  });

  it("releases only the user's own item: unassigns it and moves it back to New", async () => {
    const f = fakeAdo({ ...base, 'GET /acme/_apis/wit/workitems/ID': item({ 'System.State': 'Active', 'System.AssignedTo': ME }) });
    const r = await azureDevOps({ fetch: f.fetch }).release(CONFIG, 1234);
    expect(r).toEqual({ ok: true, message: 'You released #1234 and moved it back to New. Anyone on the team can pick it now.' });
    expect(f.calls.filter((c) => c.method === 'PATCH').map(ops)).toEqual([
      [{ op: 'test', path: '/rev', value: 7 }, { op: 'add', path: '/fields/System.AssignedTo', value: '' }],
      [{ op: 'add', path: '/fields/System.State', value: 'New' }],
    ]);
    const g = fakeAdo({ ...base, 'GET /acme/_apis/wit/workitems/ID': item({ 'System.State': 'Active', 'System.AssignedTo': ADA }) });
    expect(await azureDevOps({ fetch: g.fetch }).release(CONFIG, 1234)).toEqual({ ok: false, message: "#1234 is Ada Lovelace's now, not yours." });
  });

  it("lists the site's open items that are free or the user's, from the description or the annotation.json attachment", async () => {
    const n1 = note('n1');
    const n2 = note('n2', { page: { ...n1.page, url: 'https://staging.example.com/cart' } });
    const other = note('n3', { page: { ...n1.page, url: 'https://prod.example.com/orders' } });
    const f = fakeAdo({
      ...base,
      'POST /acme/Shop App/_apis/wit/wiql': () => ({ body: { workItems: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }] } }),
      'POST /acme/_apis/wit/workitemsbatch': () => ({ body: { value: [
        { id: 1, fields: { 'System.State': 'New', 'System.WorkItemType': 'Bug', 'System.CreatedBy': ADA, [REPRO_STEPS]: descriptionFor([n1]) } },
        { id: 2, fields: { 'System.State': 'Active', 'System.WorkItemType': 'Bug', 'System.AssignedTo': ME, 'System.CreatedBy': ADA, [REPRO_STEPS]: '<p>JSON stripped</p>' } },
        { id: 3, fields: { 'System.State': 'Closed', 'System.WorkItemType': 'Bug', [REPRO_STEPS]: descriptionFor([note('closed')]) } },
        { id: 4, fields: { 'System.State': 'New', 'System.WorkItemType': 'Bug', [REPRO_STEPS]: descriptionFor([other]) } },
      ] } }),
      'GET /acme/_apis/wit/workitems/ID': () => ({ body: { id: 2, relations: [{ rel: 'AttachedFile', url: 'https://dev.azure.com/acme/_apis/wit/attachments/f9', attributes: { name: 'annotation.json' } }] } }),
      'GET /acme/_apis/wit/attachments/f9': () => ({ body: [n2] }),
    });
    const notes = await azureDevOps({ fetch: f.fetch }).teamNotes(CONFIG, 'https://staging.example.com');
    const wiql = (JSON.parse(String(f.calls.find((c) => c.path.endsWith('/wiql'))!.body)) as { query: string }).query;
    expect(wiql).toContain("[System.Tags] CONTAINS 'agentic-ui'");
    expect(wiql).toContain("([System.AssignedTo] = '' OR [System.AssignedTo] = @Me OR [System.CreatedBy] = @Me)");
    expect(notes.map((t) => [t.key, t.annotation.id, t.source, t.assignee?.name ?? null, t.yours, t.stage])).toEqual([
      ['#1', 'n1', 'azure-devops', null, { assignee: false, reporter: false }, 'todo'],
      ['#2', 'n2', 'azure-devops', 'Jo Tester', { assignee: true, reporter: false }, 'progress'],
    ]);
  });

  describe('the tester/developer flow', () => {
    const states = (f: ReturnType<typeof fakeAdo>) => f.calls.filter((c) => c.method === 'PATCH').map(ops).map((o) => o.find((x) => x.path === '/fields/System.State')?.value);

    it('start: the assignee moves New to Active', async () => {
      const f = fakeAdo({ ...base, 'GET /acme/_apis/wit/workitems/ID': item({ 'System.State': 'New', 'System.AssignedTo': ME, 'System.CreatedBy': ADA }) });
      expect(await azureDevOps({ fetch: f.fetch }).start(CONFIG, 1234)).toEqual({ ok: true, message: '#1234 is Active now.' });
      expect(states(f)).toEqual(['Active']);
    });

    it('review: only the assignee, to the Resolved state, or an In Progress one named like review', async () => {
      const f = fakeAdo({ ...base, 'GET /acme/_apis/wit/workitems/ID': item({ 'System.State': 'Active', 'System.AssignedTo': ME, 'System.CreatedBy': ADA }) });
      expect(await azureDevOps({ fetch: f.fetch }).review(CONFIG, 1234)).toEqual({ ok: true, message: '#1234 is Resolved now: its reporter can check the fix.' });
      expect(states(f)).toEqual(['Resolved']);
      const g = fakeAdo({ ...base, 'GET /acme/_apis/wit/workitems/ID': item({ 'System.State': 'Active', 'System.AssignedTo': ADA, 'System.CreatedBy': ME }) });
      expect(await azureDevOps({ fetch: g.fetch }).review(CONFIG, 1234)).toEqual({ ok: false, message: "#1234 isn't assigned to you: Ada Lovelace has it." });
      // Scrum-like: no Resolved category, but a Doing state named for review.
      const scrum = { value: [{ name: 'To Do', category: 'Proposed' }, { name: 'Doing', category: 'InProgress' }, { name: 'In Review', category: 'InProgress' }, { name: 'Done', category: 'Completed' }] };
      const h = fakeAdo({ ...base, 'GET /acme/Shop App/_apis/wit/workitemtypes/Bug/states': () => ({ body: scrum }), 'GET /acme/_apis/wit/workitems/ID': item({ 'System.State': 'Doing', 'System.AssignedTo': ME }) });
      expect((await azureDevOps({ fetch: h.fetch }).review(CONFIG, 1234)).ok).toBe(true);
      expect(states(h)).toEqual(['In Review']);
    });

    it('resolve: only the creator closes it, from Active too', async () => {
      const f = fakeAdo({ ...base, 'GET /acme/_apis/wit/workitems/ID': item({ 'System.State': 'Active', 'System.AssignedTo': ADA, 'System.CreatedBy': ME }) });
      expect(await azureDevOps({ fetch: f.fetch }).resolve(CONFIG, 1234)).toEqual({ ok: true, message: '#1234 is Closed.' });
      expect(states(f)).toEqual(['Closed']);
      const g = fakeAdo({ ...base, 'GET /acme/_apis/wit/workitems/ID': item({ 'System.State': 'Resolved', 'System.AssignedTo': ME, 'System.CreatedBy': ADA }) });
      expect(await azureDevOps({ fetch: g.fetch }).resolve(CONFIG, 1234)).toEqual({ ok: false, message: 'Only Ada Lovelace can resolve #1234.' });
    });

    it('reopen: back to Active with the reason as a comment, same assignee', async () => {
      const f = fakeAdo({ ...base, 'GET /acme/_apis/wit/workitems/ID': item({ 'System.State': 'Resolved', 'System.AssignedTo': ADA, 'System.CreatedBy': ME }) });
      expect(await azureDevOps({ fetch: f.fetch }).reopen(CONFIG, 1234, 'Still <40px>')).toEqual({ ok: true, message: '#1234 is back in Active, with your reason as a comment.' });
      expect(f.calls.filter((c) => c.method === 'PATCH').map(ops)).toEqual([[
        { op: 'add', path: '/fields/System.State', value: 'Active' },
        { op: 'add', path: '/fields/System.History', value: '<p><b>Not fixed:</b> Still &lt;40px&gt;</p>' },
      ]]);
    });

    it('reopen with a screenshot: uploads it, links it and shows it in the comment, in the same update', async () => {
      const f = fakeAdo({ ...base, 'GET /acme/_apis/wit/workitems/ID': item({ 'System.State': 'Resolved', 'System.AssignedTo': ADA, 'System.CreatedBy': ME }) });
      const r = await azureDevOps({ fetch: f.fetch }).reopen(CONFIG, 1234, 'Still cut off', PNG);
      expect(r).toEqual({ ok: true, message: '#1234 is back in Active, with your reason and a screenshot as a comment.' });
      expect(f.calls.filter((c) => c.method === 'POST').map((c) => new URL(c.url).searchParams.get('fileName'))[0]).toMatch(/^not-fixed-\d{4}-\d{2}-\d{2}-\d{4}\.png$/);
      const url = 'https://dev.azure.com/acme/_apis/wit/attachments/f1';
      expect(f.calls.filter((c) => c.method === 'PATCH').map(ops)).toEqual([[
        { op: 'add', path: '/fields/System.State', value: 'Active' },
        { op: 'add', path: '/fields/System.History', value: `<p><b>Not fixed:</b> Still cut off</p><p><img src="${url}" alt="Screenshot of the page now"></p>` },
        { op: 'add', path: '/relations/-', value: { rel: 'AttachedFile', url, attributes: { comment: 'Not fixed' } } },
      ]]);
    });

    it('lists Resolved items as in review, for the reporter to check', async () => {
      const f = fakeAdo({
        ...base,
        'POST /acme/Shop App/_apis/wit/wiql': () => ({ body: { workItems: [{ id: 5 }] } }),
        'POST /acme/_apis/wit/workitemsbatch': () => ({ body: { value: [
          { id: 5, fields: { 'System.State': 'Resolved', 'System.WorkItemType': 'Bug', 'System.AssignedTo': ADA, 'System.CreatedBy': ME, [REPRO_STEPS]: descriptionFor([note('n5')]) } },
        ] } }),
      });
      const notes = await azureDevOps({ fetch: f.fetch }).teamNotes(CONFIG, 'https://staging.example.com');
      expect(notes.map((t) => [t.key, t.stage, t.yours])).toEqual([['#5', 'review', { assignee: false, reporter: true }]]);
    });
  });
});

describe('note menu: state and screenshot', () => {
  const STATES = { value: [
    { name: 'New', category: 'Proposed' }, { name: 'Active', category: 'InProgress' },
    { name: 'Resolved', category: 'Resolved' }, { name: 'Closed', category: 'Completed' },
  ] };
  const routes = {
    'GET /acme/Shop App/_apis/wit/workitemtypes/Bug/states': () => ({ body: STATES }),
    'GET /acme/_apis/wit/workitems/ID': () => ({ body: { id: 1234, rev: 3, fields: { 'System.WorkItemType': 'Bug', 'System.State': 'Active' } } }),
  };

  it("lists the type's other states, each with its stage, and moves the item to one", async () => {
    const f = fakeAdo(routes);
    const ado = azureDevOps({ fetch: f.fetch });
    expect(await ado.statuses(CONFIG, 1234)).toEqual({ ok: true, current: 'Active', options: [
      { id: 'New', name: 'New', stage: 'todo' },
      { id: 'Resolved', name: 'Resolved', stage: 'review' },
      { id: 'Closed', name: 'Closed', stage: 'done' },
    ] });
    expect(await ado.setStatus(CONFIG, 1234, 'Resolved')).toEqual({ ok: true, message: '#1234 is Resolved now.' });
    expect(f.calls.filter((c) => c.method === 'PATCH').map(ops)).toEqual([[{ op: 'add', path: '/fields/System.State', value: 'Resolved' }]]);
  });

  const filed = (extra: Partial<Annotation> = {}) => note('a', { extensions: { azureDevOps: { id: 1234, url: 'https://dev.azure.com/acme/Shop/_workitems/edit/1234', attachments: 'done' } }, ...extra });
  const relations = { 'GET /acme/_apis/wit/workitems/ID': () => ({ body: { id: 1234, relations: [
    { rel: 'AttachedFile', url: 'https://x/a1', attributes: { name: 'screenshot.png' } },
    { rel: 'AttachedFile', url: 'https://x/a2', attributes: { name: 'annotation.json' } },
    { rel: 'System.LinkTypes.Related', url: 'https://x/wi/9' },
  ] } }) };

  it('update screenshot: removes the old one and links the new one in one update', async () => {
    const f = fakeAdo(relations);
    const r = await azureDevOps({ fetch: f.fetch }).reshoot!(filed(), ctx());
    expect(r).toMatchObject({ ok: true, message: 'Updated the screenshot on #1234.' });
    expect(f.calls.filter((c) => c.method === 'POST').map((c) => new URL(c.url).searchParams.get('fileName'))).toEqual(['screenshot.png']);
    expect(f.calls.filter((c) => c.method === 'PATCH').map(ops)).toEqual([[
      { op: 'remove', path: '/relations/0' },
      { op: 'add', path: '/relations/-', value: { rel: 'AttachedFile', url: 'https://dev.azure.com/acme/_apis/wit/attachments/f1', attributes: { comment: '' } } },
    ]]);
  });

  it('remove screenshot: only removes it', async () => {
    const f = fakeAdo(relations);
    const r = await azureDevOps({ fetch: f.fetch }).reshoot!(filed({ screenshot: undefined }), ctx());
    expect(r).toMatchObject({ ok: true, message: 'Removed the screenshot from #1234.' });
    expect(f.calls.filter((c) => c.method === 'POST')).toHaveLength(0);
    expect(f.calls.filter((c) => c.method === 'PATCH').map(ops)).toEqual([[{ op: 'remove', path: '/relations/0' }]]);
  });
});
