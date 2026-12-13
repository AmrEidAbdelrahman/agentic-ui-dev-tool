// Linear: each note (or batch) becomes an issue in one team, signed in with a personal API
// key. Screenshots are uploaded to Linear's file storage and shown in the description; the
// annotation JSON sits under a heading at the end, which is also where teammates' pins are
// read from. Recorded flows become one issue with the video linked.

import {
  batchTitle, decodeDataUrl, flowFiles, flowMarkdown, flowTitle, imagesIn, issueLabels, issueTitle, markdownBody, megabytes, notesFromMarkdown, validateConfig,
  type Annotation, type AnnotationResult, type ConfigCheck, type ConfigOption, type ConfigSchema, type FlowFiled, type FlowIssue,
  type Handler, type HandlerContext, type HandlerResult, type TeamActionResult, type TeamNote, type TeamPerson,
} from '@agentic-ui/core';

export interface LinearConfig {
  apiKey: string;               // personal API key
  team: string;                 // team ID, or its key (ENG)
  project?: string;             // project ID; empty files issues without a project
  assignee?: string;            // default assignee's user ID; empty leaves new issues unassigned
  labels: string;               // comma separated
  perBatch: boolean;
  showTeam?: boolean;           // show the team's open issues on the site's pages
}

export const LINEAR_CONFIG_SCHEMA: ConfigSchema = {
  type: 'object',
  properties: {
    apiKey: {
      type: 'string', title: 'Personal API key', writeOnly: true,
      description: 'Create one in Linear under Settings → Account → Security & access → Personal API keys. Give it Read and Write (or Create issues and Create comments plus Read) access, limited to the teams you file into.',
    },
    team: { type: 'string', title: 'Team', 'x-options': true, 'x-depends': ['apiKey'] },
    project: { type: 'string', title: 'Project', 'x-options': true, 'x-depends': ['team'], 'x-empty': 'No project' },
    assignee: {
      type: 'string', title: 'Default assignee', 'x-options': true, 'x-depends': ['team'], 'x-empty': 'Unassigned',
      description: 'Who new issues are assigned to. You can change it for each note.',
    },
    labels: { type: 'string', title: 'Labels', default: 'agentic-ui', description: 'Comma separated, created in the team when missing. The site\'s environment is added too. The first label is how teammates\' pins find the issues.' },
    perBatch: { type: 'boolean', title: 'One issue per batch', default: false, description: 'Off: one issue per note. On: one issue for the whole batch, for small polish passes.' },
    showTeam: {
      type: 'boolean', title: 'Show the team\'s issues on the page', default: true,
      description: 'Open issues filed from a site show as pins on its pages, for anyone in the team, until someone picks one. Then only they and the reporter see it.',
    },
  },
  required: ['apiKey', 'team'],
};

/** A per-note assignee chosen in the note's popover, under `extensions.linearAssignee`. An empty id means "Unassigned". */
export interface LinearAssignee { id: string; name?: string }
export const ASSIGNEE_KEY = 'linearAssignee';

/** Stored on each annotation under `extensions.linear`. `id` is the issue's ID, or its identifier for a flow's steps (Linear takes either). */
export interface LinearLink { id: string; identifier: string; url: string }
export const LINK_KEY = 'linear';

export interface LinearHandlerOptions {
  /** Settings for the npm package. The extension passes them per send in `ctx.config` instead. */
  config?: Partial<LinearConfig>;
  label?: string;
  /** Replaceable in tests. */
  fetch?: typeof fetch;
  /** Delay between upload retries, in ms. */
  retryDelayMs?: number;
}

export const API = 'https://api.linear.app/graphql';
/** Our own cap on the description, so a huge batch doesn't make an unreadable issue. */
export const DESCRIPTION_MAX = 100_000;
/** The largest file we upload. */
export const UPLOAD_MAX = 100 * 1024 * 1024;
/** Where Linear's signed upload URLs and stored files live: Chrome is asked for both. */
export const UPLOAD_HOSTS = ['https://storage.googleapis.com/*', 'https://uploads.linear.app/*'];
const TEAM_PAGES = 3;
const DONE = new Set(['completed', 'canceled']);

export class LinearError extends Error {
  constructor(readonly status: number, message: string, readonly fields: string[] = [], readonly code = '') { super(message); }
}

/** The issue's description: comment, details and screenshots, then the JSON under a heading (Linear shows HTML as text). */
export function descriptionFor(batch: Annotation[], shots: Array<string | undefined> = [], note?: string): string {
  return markdownBody(batch, {
    max: DESCRIPTION_MAX, wrap: 'heading', shots, ...(note ? { note } : {}),
    tooLarge: 'the annotation is too large to include, so this issue won\'t show as a pin for teammates.',
  });
}

export const notesFromDescription = notesFromMarkdown;

interface LnUser { id: string; name?: string; displayName?: string; active?: boolean }
interface LnState { id: string; name: string; type: string; position: number }
interface LnIssue {
  id: string; identifier: string; url: string; description?: string | null;
  state?: { name: string; type: string } | null; assignee?: LnUser | null; creator?: LnUser | null;
  team?: { id: string } | null; labels?: { nodes: Array<{ id: string }> };
}

const ISSUE_FIELDS = 'id identifier url state { name type } assignee { id name displayName } creator { id name displayName } team { id }';

export function linear(options: LinearHandlerOptions = {}): Handler & {
  /** Files a recorded flow as one issue with the video uploaded. Throws LinearError when it can't be created. */
  fileFlow(f: FlowIssue, config: Record<string, unknown>): Promise<FlowFiled>;
  /** The team's open issues filed from `origin`, as read-only notes: the unassigned ones, and the user's own. */
  teamNotes(config: Record<string, unknown>, origin: string): Promise<TeamNote[]>;
  /** Takes a teammate's issue: checks it now, assigns the user if nobody has it, and moves it to the team's first started state. */
  pick(config: Record<string, unknown>, identifier: string): Promise<TeamActionResult>;
  /** Gives back an issue the user picked: unassigns them and moves it back to the team's first unstarted state. */
  release(config: Record<string, unknown>, identifier: string): Promise<TeamActionResult>;
} {
  const doFetch = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const retryDelay = options.retryDelayMs ?? 1000;

  function settings(given: Record<string, unknown> | undefined): LinearConfig {
    const v = validateConfig(LINEAR_CONFIG_SCHEMA, { ...options.config, ...given });
    if (!v.ok) throw new LinearError(0, `Linear settings are incomplete: ${Object.values(v.errors).join(' ')}`, Object.keys(v.errors));
    return v.value as unknown as LinearConfig;
  }

  async function gql<T>(c: Pick<LinearConfig, 'apiKey'>, query: string, variables: Record<string, unknown> = {}): Promise<T> {
    let res: Response;
    try {
      res = await doFetch(API, {
        method: 'POST',
        credentials: 'omit',
        // Personal API keys go as they are; OAuth tokens would be "Bearer …".
        headers: { authorization: c.apiKey.trim(), 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ query, variables }),
      });
    } catch (err) {
      throw new LinearError(0, `Couldn't reach Linear (${err instanceof Error ? err.message : String(err)}). Check your connection, and allow access when Chrome asks.`);
    }
    const text = await res.text();
    let body: { data?: T; errors?: Array<{ message?: string; extensions?: { code?: string; type?: string; userPresentableMessage?: string } }> } | undefined;
    try { body = text ? JSON.parse(text) : undefined; } catch { body = undefined; }
    const err = body?.errors?.[0];
    if (res.ok && body?.data && !err) return body.data;
    const code = String(err?.extensions?.code ?? err?.extensions?.type ?? '').toUpperCase();
    const message = err?.extensions?.userPresentableMessage ?? err?.message ?? '';
    if (res.status === 401 || /AUTHENTICATION/.test(code) || /authentication required|invalid api key/i.test(message)) {
      throw new LinearError(401, 'Linear rejected the API key. It may have been revoked. Create a new personal API key and update it in settings.', ['apiKey'], code);
    }
    if (res.status === 403 || /FORBIDDEN|AUTHORIZATION/.test(code)) {
      throw new LinearError(403, `Linear refused${message ? `: ${message}` : ''}. Check the API key's access and team, and that you're a member of the team.`, ['apiKey'], code);
    }
    if (res.status === 429 || /RATELIMITED/.test(code)) {
      throw new LinearError(429, 'Linear is rate limiting the API key. Wait a minute and try again.', [], code);
    }
    if (/ENTITY_NOT_FOUND|NOT_FOUND/.test(code) || /entity not found/i.test(message)) {
      throw new LinearError(404, message || 'Not found.', [], code);
    }
    const fields = /assignee/i.test(message) ? ['assignee'] : /project/i.test(message) ? ['project'] : /team/i.test(message) ? ['team'] : [];
    throw new LinearError(res.ok ? 400 : res.status, `Linear returned an error${message ? `: ${message}` : ` (${res.status})`}`, fields, code);
  }

  /** The team's ID from the settings, which may hold its key (ENG), per key. */
  const teamIds = new Map<string, Promise<string>>();
  function teamId(c: LinearConfig): Promise<string> {
    const t = c.team.trim();
    // IDs are UUIDs; keys are short letters and digits.
    if (/^[0-9a-f-]{36}$/i.test(t)) return Promise.resolve(t);
    const k = `${c.apiKey}|${t.toUpperCase()}`;
    let hit = teamIds.get(k);
    if (!hit) {
      hit = gql<{ teams: { nodes: Array<{ id: string }> } }>(c, 'query($key: String!) { teams(filter: { key: { eqIgnoreCase: $key } }) { nodes { id } } }', { key: t })
        .then((d) => {
          const id = d.teams.nodes[0]?.id;
          if (!id) throw new LinearError(0, `Linear has no team with the key ${t}, or the API key can't see it.`, ['team']);
          return id;
        });
      hit.catch(() => teamIds.delete(k));
      teamIds.set(k, hit);
    }
    return hit;
  }

  /** Who the key belongs to, per key. */
  const selves = new Map<string, Promise<LnUser>>();
  function me(c: Pick<LinearConfig, 'apiKey'>): Promise<LnUser> {
    let hit = selves.get(c.apiKey);
    if (!hit) {
      hit = gql<{ viewer: LnUser }>(c, 'query { viewer { id name displayName } }').then((d) => d.viewer);
      hit.catch(() => selves.delete(c.apiKey));
      selves.set(c.apiKey, hit);
    }
    return hit;
  }

  /** The team's workflow states, in board order, per team. */
  const stateCache = new Map<string, Promise<LnState[]>>();
  function states(c: LinearConfig, team: string): Promise<LnState[]> {
    let hit = stateCache.get(team);
    if (!hit) {
      hit = gql<{ team: { states: { nodes: LnState[] } } }>(c, 'query($id: String!) { team(id: $id) { states(first: 100) { nodes { id name type position } } } }', { id: team })
        .then((d) => [...d.team.states.nodes].sort((a, b) => a.position - b.position));
      hit.catch(() => stateCache.delete(team));
      stateCache.set(team, hit);
    }
    return hit;
  }

  /** The labels' IDs in the team (team or workspace labels), creating missing ones in the team. Unknown ones that can't be created are left out. */
  const labelCache = new Map<string, Promise<string | null>>();
  async function labelIds(c: LinearConfig, team: string, names: string[]): Promise<{ ids: string[]; missing: string[] }> {
    const ids: string[] = [];
    const missing: string[] = [];
    for (const name of names) {
      const k = `${team}|${name.toLowerCase()}`;
      let hit = labelCache.get(k);
      if (!hit) {
        hit = (async () => {
          const found = await gql<{ issueLabels: { nodes: Array<{ id: string; isGroup?: boolean; team?: { id: string } | null }> } }>(c,
            'query($name: String!) { issueLabels(first: 50, filter: { name: { eqIgnoreCase: $name } }) { nodes { id isGroup team { id } } } }', { name });
          const usable = found.issueLabels.nodes.filter((l) => !l.isGroup && (!l.team || l.team.id === team));
          const label = usable.find((l) => l.team?.id === team) ?? usable[0];
          if (label) return label.id;
          const made = await gql<{ issueLabelCreate: { success: boolean; issueLabel?: { id: string } } }>(c,
            'mutation($input: IssueLabelCreateInput!) { issueLabelCreate(input: $input) { success issueLabel { id } } }', { input: { name, teamId: team } });
          return made.issueLabelCreate.issueLabel?.id ?? null;
        })();
        // A label that can't be found or created isn't cached, so the next send tries again.
        hit.then((id) => { if (!id) labelCache.delete(k); }, () => labelCache.delete(k));
        labelCache.set(k, hit);
      }
      const id = await hit.catch(() => null);
      if (id) ids.push(id);
      else missing.push(name);
    }
    return { ids, missing };
  }

  /** The project, if it belongs to the team: a site with its own team may still have the default team's project in its settings. */
  const projectTeams = new Map<string, Promise<string[]>>();
  async function projectFor(c: LinearConfig, team: string): Promise<string | undefined> {
    if (!c.project) return undefined;
    let hit = projectTeams.get(c.project);
    if (!hit) {
      hit = gql<{ project: { teams: { nodes: Array<{ id: string }> } } }>(c, 'query($id: String!) { project(id: $id) { teams { nodes { id } } } }', { id: c.project })
        .then((d) => d.project.teams.nodes.map((t) => t.id));
      hit.catch(() => projectTeams.delete(c.project!));
      projectTeams.set(c.project, hit);
    }
    const teams = await hit.catch(() => [] as string[]);
    return teams.includes(team) ? c.project : undefined;
  }

  /** Uploads one file to Linear's storage, retried. Returns its asset URL, or null. */
  async function upload(c: LinearConfig, f: { name: string; blob: Blob }): Promise<string | null> {
    if (f.blob.size > UPLOAD_MAX) return null;
    const type = f.blob.type || 'application/octet-stream';
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const d = await gql<{ fileUpload: { success: boolean; uploadFile?: { uploadUrl: string; assetUrl: string; headers: Array<{ key: string; value: string }> } } }>(c,
          'mutation($contentType: String!, $filename: String!, $size: Int!) { fileUpload(contentType: $contentType, filename: $filename, size: $size) { success uploadFile { uploadUrl assetUrl headers { key value } } } }',
          { contentType: type, filename: f.name, size: f.blob.size });
        const u = d.fileUpload.uploadFile;
        if (!d.fileUpload.success || !u) throw new LinearError(0, 'Linear didn\'t give an upload URL.');
        const headers: Record<string, string> = { 'content-type': type, 'cache-control': 'public, max-age=31536000' };
        // The signed URL only accepts exactly the headers Linear returned.
        for (const h of u.headers) headers[h.key] = h.value;
        const put = await doFetch(u.uploadUrl, { method: 'PUT', credentials: 'omit', headers, body: f.blob });
        if (!put.ok) throw new LinearError(put.status, `The upload returned ${put.status}.`);
        return u.assetUrl;
      } catch (err) {
        if (err instanceof LinearError && [401, 403].includes(err.status) && err.fields.length) return null;
        if (attempt < 2) await new Promise((r) => setTimeout(r, retryDelay * (attempt + 1)));
      }
    }
    return null;
  }

  async function screenshots(c: LinearConfig, group: Annotation[]): Promise<{ shots: Array<string | undefined>; failed: number }> {
    const shots: Array<string | undefined> = [];
    let failed = 0;
    for (const [i, a] of group.entries()) {
      const shot = a.screenshot?.dataUrl ? decodeDataUrl(a.screenshot.dataUrl) : null;
      if (!shot) { shots.push(undefined); continue; }
      const name = group.length === 1 ? `screenshot.${shot.ext}` : `screenshot-${i + 1}.${shot.ext}`;
      const url = await upload(c, { name, blob: new Blob([shot.bytes as BlobPart], { type: shot.type }) });
      if (!url) failed++;
      shots.push(url ? `![${name}](${url})` : undefined);
    }
    return { shots, failed };
  }

  interface Created { issue: LnIssue; labelsMissing: string[] }
  async function createIssue(c: LinearConfig, f: { title: string; description: string; labels: string[]; assignee?: string; priority?: number }): Promise<Created> {
    const team = await teamId(c);
    const { ids, missing } = await labelIds(c, team, f.labels);
    const project = await projectFor(c, team);
    const d = await gql<{ issueCreate: { success: boolean; issue?: LnIssue } }>(c,
      `mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { ${ISSUE_FIELDS} } } }`,
      { input: { teamId: team, title: f.title, description: f.description, labelIds: ids, ...(project ? { projectId: project } : {}), ...(f.assignee ? { assigneeId: f.assignee } : {}), ...(f.priority ? { priority: f.priority } : {}) } });
    if (!d.issueCreate.success || !d.issueCreate.issue) throw new LinearError(0, 'Linear didn\'t create the issue.');
    return { issue: d.issueCreate.issue, labelsMissing: missing };
  }

  async function fileFlow(f: FlowIssue, raw: Record<string, unknown>): Promise<FlowFiled> {
    const c = settings(raw);
    const tooBig = !!f.video && f.video.size > UPLOAD_MAX;
    const video = tooBig || !f.video ? null : await upload(c, { name: f.fileName ?? 'flow.mp4', blob: f.video });
    const extras: string[] = [];
    let extrasFailed = 0;
    for (const x of flowFiles(f)) {
      const url = await upload(c, x);
      if (url) extras.push(x.name.endsWith('.json') ? `[${x.name}](${url})` : `**${x.name.replace(/\.\w+$/, '')}**\n\n![${x.name}](${url})`);
      else extrasFailed++;
    }
    const { issue } = await createIssue(c, {
      title: flowTitle(f),
      description: flowMarkdown(f, { max: DESCRIPTION_MAX, ...(video ? { video: `[▶ ${f.fileName}](${video})` } : {}), files: extras }),
      labels: issueLabels(c.labels, f.env),
      ...(c.assignee ? { assignee: c.assignee } : {}),
    });
    const key = issue.identifier;
    if (!f.video) return { key, url: issue.url, attached: !extrasFailed, message: extrasFailed ? `Filed ${key}, but the replay couldn't be uploaded.` : `Filed ${key} with the replay.` };
    if (tooBig) return { key, url: issue.url, attached: false, message: `Filed ${key}, but the video (${megabytes(f.video!.size)}) is over the ${megabytes(UPLOAD_MAX)} the extension uploads. Download it from the recording and attach a shorter one.` };
    if (!video) return { key, url: issue.url, attached: false, message: `Filed ${key}, but the video couldn't be uploaded. Download it from the recording and attach it by hand.` };
    return { key, url: issue.url, attached: true, message: `Filed ${key} with the video${extrasFailed ? ', but some step screenshots couldn\'t be uploaded' : ''}.` };
  }

  const nameOf = (u: LnUser) => u.displayName || u.name || 'Someone';
  const person = (u: LnUser): TeamPerson => ({ id: u.id, name: u.name || nameOf(u) });

  function existing(a: Annotation): LinearLink | undefined {
    const l = a.extensions?.[LINK_KEY] as LinearLink | undefined;
    return l && typeof l.id === 'string' ? l : undefined;
  }

  function failure(err: unknown, total: number, done = 0): HandlerResult {
    const e = err instanceof LinearError ? err : new LinearError(0, err instanceof Error ? err.message : String(err));
    const settingsProblem = e.fields.length > 0 || e.status === 401 || e.status === 403;
    const prefix = done > 0 ? `Created ${done} of ${total} issues, then: ` : '';
    return { ok: false, message: prefix + e.message, ...(settingsProblem ? { fix: 'settings' as const } : {}), ...(e.fields.length ? { fields: e.fields } : {}) };
  }

  async function teamNotes(raw: Record<string, unknown>, origin: string): Promise<TeamNote[]> {
    const c = settings(raw);
    const team = await teamId(c);
    const label = issueLabels(c.labels)[0] ?? 'agentic-ui';
    const user = await me(c).catch(() => null);
    const issues: Array<LnIssue & { description?: string | null }> = [];
    let after: string | null = null;
    for (let page = 0; page < TEAM_PAGES; page++) {
      const d: { issues: { nodes: LnIssue[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } = await gql(c,
        `query($team: ID!, $label: String!, $after: String) { issues(first: 100, after: $after, orderBy: createdAt, filter: {
          team: { id: { eq: $team } }, labels: { some: { name: { eqIgnoreCase: $label } } }, state: { type: { nin: ["completed", "canceled"] } }
        }) { nodes { ${ISSUE_FIELDS} description } pageInfo { hasNextPage endCursor } } }`,
        { team, label, after });
      issues.push(...d.issues.nodes);
      if (!d.issues.pageInfo.hasNextPage) break;
      after = d.issues.pageInfo.endCursor;
    }
    const out: TeamNote[] = [];
    for (const i of issues) {
      if (i.state && DONE.has(i.state.type)) continue;
      const assignee = i.assignee ?? null;
      const reporter = i.creator ?? undefined;
      const mine = (u: LnUser | null | undefined) => !!user && !!u && u.id === user.id;
      // Free to pick, or the user's own: once picked, an issue is only for its assignee and its reporter.
      if (assignee && !(mine(assignee) || mine(reporter))) continue;
      const lines = [`Assignee: ${assignee ? nameOf(assignee) : 'Unassigned'}`, ...(reporter ? [`Reported by ${nameOf(reporter)}`] : [])];
      for (const a of notesFromDescription(i.description)) {
        let from = '';
        try { from = new URL(a.page.url).origin; } catch { continue; }
        if (from !== origin) continue;
        out.push({
          annotation: a, key: i.identifier, url: i.url, status: i.state?.name ?? 'Open', done: false, lines,
          source: 'linear',
          assignee: assignee ? person(assignee) : null,
          ...(reporter ? { reporter: person(reporter) } : {}),
          ...(user ? { yours: { assignee: mine(assignee), reporter: mine(reporter) } } : {}),
        });
      }
    }
    return out;
  }

  const issueNow = async (c: LinearConfig, id: string) =>
    (await gql<{ issue: LnIssue }>(c, `query($id: String!) { issue(id: $id) { ${ISSUE_FIELDS} } }`, { id })).issue;
  const update = (c: LinearConfig, id: string, input: Record<string, unknown>) =>
    gql<{ issueUpdate: { success: boolean } }>(c, 'mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }', { id, input });

  function actionFailure(err: unknown, what: string): TeamActionResult {
    const e = err instanceof LinearError ? err : new LinearError(0, err instanceof Error ? err.message : String(err));
    if (e.status === 404) return { ok: false, message: `${what}: the issue is gone, or you can't see it.` };
    return { ok: false, message: `${what}: ${e.message}` };
  }

  async function pick(raw: Record<string, unknown>, key: string): Promise<TeamActionResult> {
    let c: LinearConfig;
    try { c = settings(raw); } catch (err) { return { ok: false, message: (err as Error).message }; }
    try {
      const user = await me(c);
      const now = await issueNow(c, key);
      if (now.state && DONE.has(now.state.type)) return { ok: false, message: `${key} is already ${now.state.name}.` };
      if (now.assignee && now.assignee.id !== user.id) return { ok: false, message: `${nameOf(now.assignee)} already picked ${key}.` };
      // Not started yet (triage, backlog, todo): move it to the team's first started state.
      const started = now.state && now.team && ['triage', 'backlog', 'unstarted'].includes(now.state.type)
        ? (await states(c, now.team.id).catch(() => [])).find((s) => s.type === 'started') : undefined;
      if (now.assignee?.id !== user.id || started) await update(c, now.id, { assigneeId: user.id, ...(started ? { stateId: started.id } : {}) });
      // Linear can't assign only-if-unassigned: read it back, in case someone picked at the same moment.
      const after = await issueNow(c, key);
      if (after.assignee && after.assignee.id !== user.id) return { ok: false, message: `${nameOf(after.assignee)} picked ${key} at the same moment.` };
      return { ok: true, message: `You picked ${key}.${started ? ` It's ${started.name} now.` : ''}` };
    } catch (err) {
      return actionFailure(err, `Couldn't pick ${key}`);
    }
  }

  async function release(raw: Record<string, unknown>, key: string): Promise<TeamActionResult> {
    let c: LinearConfig;
    try { c = settings(raw); } catch (err) { return { ok: false, message: (err as Error).message }; }
    try {
      const user = await me(c);
      const now = await issueNow(c, key);
      if (now.assignee?.id !== user.id) return { ok: false, message: now.assignee ? `${key} is ${nameOf(now.assignee)}'s now, not yours.` : `${key} isn't assigned to anyone.` };
      const back = now.state?.type === 'started' && now.team
        ? (await states(c, now.team.id).catch(() => [])).find((s) => s.type === 'unstarted') : undefined;
      await update(c, now.id, { assigneeId: null, ...(back ? { stateId: back.id } : {}) });
      return { ok: true, message: `You released ${key}${back ? ` and moved it back to ${back.name}` : ''}. Anyone on the team can pick it now.` };
    } catch (err) {
      return actionFailure(err, `Couldn't release ${key}`);
    }
  }

  return {
    name: 'linear',
    label: options.label ?? 'Send to Linear',
    schemaVersions: [1],
    twoWay: false,
    files: true,
    unfileCloses: true,
    configSchema: LINEAR_CONFIG_SCHEMA,

    async configOptions(field: string, raw: Record<string, unknown>): Promise<ConfigOption[]> {
      const c = { ...options.config, ...raw } as LinearConfig;
      if (field === 'team') {
        const d = await gql<{ teams: { nodes: Array<{ id: string; name: string; key: string }> } }>(c, 'query { teams(first: 250) { nodes { id name key } } }');
        return d.teams.nodes.map((t) => ({ value: t.id, label: `${t.name} (${t.key})` })).sort((a, b) => a.label.localeCompare(b.label));
      }
      if (field === 'project') {
        const d = await gql<{ team: { projects: { nodes: Array<{ id: string; name: string; completedAt?: string | null; canceledAt?: string | null; archivedAt?: string | null }> } } }>(c,
          'query($id: String!) { team(id: $id) { projects(first: 250) { nodes { id name completedAt canceledAt archivedAt } } } }', { id: await teamId(c) });
        return d.team.projects.nodes.filter((p) => !p.completedAt && !p.canceledAt && !p.archivedAt).map((p) => ({ value: p.id, label: p.name })).sort((a, b) => a.label.localeCompare(b.label));
      }
      if (field === 'assignee') {
        const d = await gql<{ team: { members: { nodes: LnUser[] } } }>(c,
          'query($id: String!) { team(id: $id) { members(first: 250) { nodes { id name displayName active } } } }', { id: await teamId(c) });
        return d.team.members.nodes.filter((u) => u.active !== false).map((u) => ({ value: u.id, label: u.name || nameOf(u) })).sort((a, b) => a.label.localeCompare(b.label));
      }
      return [];
    },

    async checkConfig(raw: Record<string, unknown>): Promise<ConfigCheck> {
      const c = { ...options.config, ...raw } as LinearConfig;
      if (!c.apiKey) return { ok: false, message: 'Fill in the API key first.' };
      try {
        const u = await gql<{ viewer: LnUser; organization: { name: string } }>(c, 'query { viewer { id name displayName } organization { name } }');
        return { ok: true, message: `Connected to ${u.organization.name} as ${u.viewer.name || nameOf(u.viewer)}.` };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    },

    async send(batch: Annotation[], ctx: HandlerContext): Promise<HandlerResult> {
      let c: LinearConfig;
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
      const keys: string[] = [];
      const missingLabels = new Set<string>();
      let shotsFailed = 0;
      for (const group of groups) {
        const first = group[0]!;
        const chosen = first.extensions?.[ASSIGNEE_KEY] as LinearAssignee | undefined;
        const assignee = chosen ? chosen.id : c.assignee;
        let created: Created;
        try {
          // Uploaded first: the description shows them, and a failed upload never blocks the issue.
          const { shots, failed } = await screenshots(c, group);
          shotsFailed += failed;
          created = await createIssue(c, {
            title: group.length === 1 ? issueTitle(first) : batchTitle(group),
            description: descriptionFor(group, shots, failed ? '_The screenshot couldn\'t be uploaded._' : undefined),
            labels: [...new Set(group.flatMap((a) => issueLabels(c.labels, a.build?.env)))],
            ...(assignee ? { assignee } : {}),
            // The severity the tester confirmed, as the team maps it to Linear's 1 (urgent) to 4 (low).
            ...(linearPriority(first) ? { priority: linearPriority(first) } : {}),
          });
        } catch (err) {
          const f = failure(err, groups.length, keys.length);
          for (const a of groups.slice(groups.indexOf(group)).flat()) results.push({ id: a.id, ok: false, message: f.message! });
          return { ...f, results };
        }
        for (const l of created.labelsMissing) missingLabels.add(l);
        const { issue } = created;
        keys.push(issue.identifier);
        const link: LinearLink = { id: issue.id, identifier: issue.identifier, url: issue.url };
        for (const a of group) await report({ id: a.id, ok: true, link: link.url, extensions: { [LINK_KEY]: link } });
      }
      const all = [...new Set(results.map((r) => (r.extensions?.[LINK_KEY] as LinearLink | undefined)?.identifier).filter((x): x is string => !!x))];
      const n = all.length;
      const first = issueLabels(c.labels)[0];
      const warnings = [
        shotsFailed ? `${shotsFailed === 1 ? 'A screenshot' : `${shotsFailed} screenshots`} couldn't be uploaded.` : '',
        missingLabels.size ? `Linear couldn't find or create the label${missingLabels.size === 1 ? '' : 's'} ${[...missingLabels].join(', ')}${first && missingLabels.has(first) ? ', so these issues won\'t show as team pins' : ''}.` : '',
      ].filter(Boolean);
      return {
        ok: true,
        links: [...new Set(results.map((r) => r.link).filter((l): l is string => !!l))],
        results,
        message: [`Filed ${n} issue${n === 1 ? '' : 's'}: ${all.join(', ')}.`, ...warnings].join(' '),
      };
    },

    fileFlow,
    teamNotes,
    pick,
    release,

    /** Rewrites the notes' issues (title, description, priority) from the notes as they are now; the uploaded screenshots stay. */
    async refile(batch: Annotation[], ctx: HandlerContext): Promise<HandlerResult> {
      let c: LinearConfig;
      try { c = settings(ctx.config); } catch (err) { return failure(err, batch.length); }
      const results: AnnotationResult[] = [];
      const updated: string[] = [];
      const errors: string[] = [];
      const byIssue = new Map<string, { link: LinearLink; notes: Annotation[] }>();
      for (const a of batch) {
        const l = existing(a);
        if (!l) { results.push({ id: a.id, ok: false, message: 'This note has no Linear issue yet.' }); continue; }
        byIssue.set(l.id, { link: l, notes: [...(byIssue.get(l.id)?.notes ?? []), a] });
      }
      for (const { link, notes } of byIssue.values()) {
        const first = notes[0]!;
        const priority = linearPriority(first);
        let message: string | undefined;
        try {
          const now = await gql<{ issue: { description?: string | null } | null }>(c, 'query($id: String!) { issue(id: $id) { description } }', { id: link.id });
          if (!now.issue) throw new LinearError(404, 'not found');
          const d = await gql<{ issueUpdate: { success: boolean } }>(c,
            'mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }',
            { id: link.id, input: { title: notes.length === 1 ? issueTitle(first) : batchTitle(notes), description: descriptionFor(notes, imagesIn(now.issue.description)), ...(priority ? { priority } : {}) } });
          if (!d.issueUpdate.success) throw new LinearError(0, 'Linear didn\'t update the issue.');
          updated.push(link.identifier);
        } catch (err) {
          const e = err instanceof LinearError ? err : new LinearError(0, err instanceof Error ? err.message : String(err));
          message = e.status === 404 || /not found|entity not found/i.test(e.message) ? `${link.identifier} is gone from Linear, or you can no longer see it.` : `Couldn't update ${link.identifier}: ${e.message}`;
          errors.push(message);
        }
        for (const a of notes) results.push({ id: a.id, ok: !message, ...(message ? { message } : { link: link.url }) });
      }
      const done = updated.length ? `Updated ${updated.join(', ')} in Linear.` : '';
      return { ok: errors.length === 0 && results.every((r) => r.ok), results, message: [done, ...errors].filter(Boolean).join(' ') || 'Nothing to update in Linear.' };
    },

    /** Cancels the notes' issues (moves them to the team's Canceled state). One already gone counts as done. */
    async unfile(batch: Annotation[], ctx: HandlerContext): Promise<HandlerResult> {
      let c: LinearConfig;
      try { c = settings(ctx.config); } catch (err) { return failure(err, batch.length); }
      const results: AnnotationResult[] = [];
      const canceled: string[] = [];
      const errors: string[] = [];
      const byIssue = new Map<string, { link: LinearLink; notes: Annotation[] }>();
      for (const a of batch) {
        const l = existing(a);
        if (!l) { results.push({ id: a.id, ok: true }); continue; }
        const hit = byIssue.get(l.id) ?? { link: l, notes: [] };
        hit.notes.push(a);
        byIssue.set(l.id, hit);
      }
      for (const { link, notes } of byIssue.values()) {
        let message: string | undefined;
        try {
          const now = await issueNow(c, link.id);
          if (!now.state || !DONE.has(now.state.type)) {
            const to = now.team ? (await states(c, now.team.id)).find((s) => s.type === 'canceled') : undefined;
            if (!to) throw new LinearError(0, 'its team has no Canceled state.');
            await update(c, now.id, { stateId: to.id });
          }
          canceled.push(link.identifier);
        } catch (err) {
          const e = err instanceof LinearError ? err : new LinearError(0, String(err));
          if (e.status === 404) canceled.push(link.identifier);
          else message = `Couldn't cancel ${link.identifier}: ${e.message}`;
        }
        if (message) errors.push(message);
        for (const a of notes) results.push({ id: a.id, ok: !message, ...(message ? { message } : {}) });
      }
      const n = canceled.length;
      const done = n ? `Canceled ${canceled.join(', ')} in Linear.` : '';
      return { ok: errors.length === 0, results, message: [done, ...errors].filter(Boolean).join(' ') || 'Nothing to cancel in Linear.' };
    },
  };
}

/** The note's severity as a Linear priority (1 urgent … 4 low), from the team's mapping; undefined when there is none. */
export function linearPriority(a: Annotation): number | undefined {
  const n = Number(a.report?.trackers?.linear);
  return Number.isInteger(n) && n >= 1 && n <= 4 ? n : undefined;
}
