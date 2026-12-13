import { describe, expect, it } from 'vitest';
import { CaptureQueue, CAPTURE_GAP_MS } from '../src/screenshot.js';
import { CONNECTORS, siteConnectors, siteDestination, teamConnectors } from '../src/connectors/index.js';
import { WORKERS } from '../src/connectors/worker.js';
import { DEFAULT_DETAILS, isLocal, linkGroups, linkedOrigins, mapUrl, mergeGroups, migrateSite, normBase, siteBase, originOf, parsePageValues, teamOrigins } from '../src/shared.js';

describe('sites', () => {
  it('runs only on http(s) pages, keyed by origin', () => {
    expect(originOf('https://staging.example.com/orders?x=1#y')).toBe('https://staging.example.com');
    expect(originOf('chrome://extensions')).toBeNull();
    expect(originOf(undefined)).toBeNull();
  });

  const names = (origin: string, s: Parameters<typeof siteConnectors>[1], connected: string[]) => siteConnectors(origin, s, connected).map((c) => c.name);

  it('has Copy everywhere, the agent on localhost, and the only connected destination', () => {
    expect(isLocal('http://localhost:5173')).toBe(true);
    expect(isLocal('http://127.0.0.1:3000')).toBe(true);
    expect(isLocal('https://localhost.example.com')).toBe(false);
    expect(names('http://localhost:5173', {}, [])).toEqual(['clipboard', 'mcp']);
    expect(names('https://staging.example.com', {}, [])).toEqual(['clipboard']);
    expect(names('https://staging.example.com', {}, ['linear'])).toEqual(['clipboard', 'linear']);
    // Several connected: the site has none until it picks one.
    expect(names('https://staging.example.com', {}, ['jira', 'slack'])).toEqual(['clipboard']);
  });

  it('uses the site\'s one pick, and its agent switch', () => {
    expect(names('http://localhost:5173', { destination: 'jira', agent: true }, ['jira', 'slack'])).toEqual(['clipboard', 'mcp', 'jira']);
    expect(names('http://localhost:5173', { destination: null, agent: false }, ['jira'])).toEqual(['clipboard']);
    expect(names('https://app.example.com', { destination: 'slack', agent: true }, [])).toEqual(['clipboard', 'mcp', 'slack']);
    // A connector removed since the site picked it counts as none.
    expect(siteDestination({ destination: 'gone' }, ['jira'])).toBeNull();
  });

  it('lists team notes from the site\'s destination and its linked sites\'', () => {
    const linked = (o: string) => (o === 'https://staging.example.com' ? { destination: 'github' } : undefined);
    const team = teamConnectors('http://localhost:5173', { destination: null }, ['https://staging.example.com'], linked, ['jira', 'github']);
    expect(team.map((c) => c.name)).toEqual(['github']);
  });

  it('maps a page between sites whose apps live under different paths', () => {
    expect(mapUrl('https://you.github.io/agentic-ui/orders?tab=2', '/agentic-ui', 'http://localhost:5173', '')).toBe('http://localhost:5173/orders?tab=2');
    expect(mapUrl('https://you.github.io/agentic-ui/', '/agentic-ui', 'http://localhost:5173', '')).toBe('http://localhost:5173/');
    expect(mapUrl('http://localhost:5173/', '', 'https://you.github.io', '/agentic-ui')).toBe('https://you.github.io/agentic-ui/');
    expect(mapUrl('https://you.github.io/agentic-uix', '/agentic-ui', 'http://l', '')).toBe('http://l/agentic-uix');
    const sync = {
      'site:https://you.github.io': { teamFrom: ['http://localhost:5173'], basePath: '/agentic-ui' },
      'site:http://localhost:5173': { teamFrom: ['https://staging.example.com'] },
    };
    expect(siteBase('https://you.github.io', sync)).toBe('/agentic-ui');
    expect(siteBase('https://staging.example.com', sync)).toBe('');
    expect(siteBase('http://localhost:5173', sync)).toBe('');
    expect(normBase('app/')).toBe('/app');
  });

  it('links every site in a group, takes app paths from the group, and merges groups that share a site', () => {
    const sync = {
      'agentic-ui:links': [
        { id: 'a', name: 'Invoices', sites: ['http://localhost:5173', 'https://you.github.io/agentic-ui/x', 'https://prod.example.com'], paths: { 'https://you.github.io': 'agentic-ui/' } },
        { id: 'b', name: '', sites: ['https://lonely.example.com'] },
      ],
      'site:https://you.github.io': { basePath: '/ignored' },
    };
    expect(linkedOrigins('https://prod.example.com', sync)).toEqual(['http://localhost:5173', 'https://you.github.io']);
    expect(linkGroups(sync)).toHaveLength(1);
    expect(siteBase('https://you.github.io', sync)).toBe('/agentic-ui');
    expect(siteBase('http://localhost:5173', sync)).toBe('');
    const merged = mergeGroups([
      { id: 'x', name: '', sites: ['http://a', 'http://b'] },
      { id: 'y', name: 'App', sites: ['http://c', 'http://d'], paths: { 'http://c': '/c' } },
      { id: 'z', name: '', sites: ['http://b', 'http://c'] },
    ]);
    expect(merged).toEqual([{ id: 'x', name: 'App', sites: ['http://a', 'http://b', 'http://c', 'http://d'], paths: { 'http://c': '/c' } }]);
  });

  it('links sites both ways, whichever side set the link', () => {
    const sync = {
      'site:https://staging.example.com': { teamFrom: ['http://localhost:5173'] },
      'site:http://localhost:5173': {},
      'site:https://app.example.com': { teamFrom: ['https://staging.example.com'] },
      'handler:jira': { teamFrom: ['http://localhost:5173'] },
    };
    expect(linkedOrigins('http://localhost:5173', sync)).toEqual(['https://staging.example.com']);
    expect(linkedOrigins('https://staging.example.com', sync).sort()).toEqual(['http://localhost:5173', 'https://app.example.com']);
    expect(teamOrigins('https://app.example.com', sync)).toEqual(['https://app.example.com', 'https://staging.example.com']);
  });

  it('moves the old buttons to one destination and the agent switch', () => {
    expect(migrateSite({ handlers: ['clipboard', 'export', 'mcp'] })).toEqual({ destination: null, agent: true });
    expect(migrateSite({ handlers: ['slack', 'jira', 'clipboard'] })).toEqual({ destination: 'jira', agent: false });
    expect(migrateSite({ handlers: ['github', 'mcp', 'gitlab'] })).toEqual({ destination: 'github', agent: true });
  });

  it('moves the old Jira project override under connectors', () => {
    expect(migrateSite({ env: 'staging', jiraProject: 'SHOP' })).toEqual({ env: 'staging', connectors: { jira: { project: 'SHOP' } } });
    const current = { connectors: { jira: { project: 'WEB' } } };
    expect(migrateSite(current)).toBe(current);
  });
});

describe('details settings', () => {
  it('turns everything on by default except the HTML snippet', () => {
    expect(DEFAULT_DETAILS.browser).toBe(true);
    expect(DEFAULT_DETAILS.errors).toBe(true);
    expect(DEFAULT_DETAILS.html).toBe(false);
  });

  it('reads page value lines and skips anything else', () => {
    expect(parsePageValues('Role = window.__USER__.role\nExperiment = meta experiment\nbad line\nX = document.cookie')).toEqual([
      { label: 'Role', kind: 'global', value: '__USER__.role' },
      { label: 'Experiment', kind: 'meta', value: 'experiment' },
    ]);
  });
});

describe('connectors', () => {
  it('have unique names, a handler where they send, and match it', async () => {
    expect(new Set(CONNECTORS.map((c) => c.name)).size).toBe(CONNECTORS.length);
    for (const c of CONNECTORS) {
      const w = WORKERS.find((x) => x.name === c.name);
      // Page connectors build their handler themselves; worker connectors in their worker part.
      expect(c.runs === 'page' ? !!c.create && !w : !!w && !c.create).toBe(true);
      if (c.name === 'mcp') continue; // needs a paired bridge to build its handler
      const h = c.create ? c.create('https://staging.example.com') : await w!.create('https://staging.example.com');
      expect(h.name).toBe(c.name);
      expect(h.twoWay).toBe(c.twoWay);
      expect(!!h.files).toBe(!!c.files);
      if (c.settings) expect(h.configSchema).toBe(c.settings.schema);
    }
  });
});

describe('CaptureQueue', () => {
  it('runs captures one at a time, spaced for Chrome\'s rate limit, and survives failures', async () => {
    const q = new CaptureQueue();
    const times: number[] = [];
    const run = (fail = false) => q.run(async () => { times.push(Date.now()); if (fail) throw new Error('x'); return times.length; });
    const results = await Promise.allSettled([run(), run(true), run()]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(CAPTURE_GAP_MS - 5);
    expect(times[2]! - times[1]!).toBeGreaterThanOrEqual(CAPTURE_GAP_MS - 5);
  });
});
