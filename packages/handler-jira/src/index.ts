import {
  AGENT_CONTEXT_TITLE, agentJson, batchHeading, noteLead, batchJson, batchTitle, flowFiles, flowSections, flowTitle, ISSUE_TITLE_MAX, issueDetails, issueLabels,
  decodeDataUrl, issueTitle, JSON_TOO_LARGE, megabytes, noteFiles, SCREENSHOT_FILE, noteForIssue, notesFromJson, truncate, validateConfig,
  type Annotation, type AnnotationResult, type ConfigCheck, type ConfigOption, type ConfigSchema, type FlowIssue, type FlowFiled, type Handler,
  type HandlerContext, type HandlerResult, type TeamActionResult, type TeamNote, type TeamStage, type TeamStatusList,
} from '@agentic-ui/core';
import { codeBlock, doc, expand, markdownToAdf, paragraph, type AdfDoc, type AdfNode } from './adf.js';

export { markdownToAdf, doc, paragraph, codeBlock, expand, inline, type AdfDoc, type AdfNode } from './adf.js';
// Shared with other trackers; kept under their old names for the package's users.
export {
  agentJson, decodeDataUrl, noteForIssue, problemSummary, flowJson, FLOW_EVENTS_IN_DESCRIPTION, issueTitle as summaryFor,
  type FlowIssue, type FlowFiled,
} from '@agentic-ui/core';

export interface JiraConfig {
  site: string;                 // https://acme.atlassian.net
  email: string;
  token: string;
  tokenKind: 'classic' | 'scoped';
  cloudId?: string;             // scoped tokens only, looked up during setup
  project: string;              // project key
  issueType: string;            // issue type id
  assignee?: string;            // default assignee's account ID; empty uses the project's default
  labels: string;               // comma separated
  perBatch: boolean;
  showTeam?: boolean;           // show the team's open issues on the site's pages
  reviewStatus?: string;        // the status a deployed fix waits in for its reporter; empty finds it by name
  fieldValues?: string;         // JSON object: required field id -> value
}

export const JIRA_CONFIG_SCHEMA: ConfigSchema = {
  type: 'object',
  properties: {
    site: { type: 'string', title: 'Jira site', description: 'For example https://acme.atlassian.net', format: 'uri' },
    email: { type: 'string', title: 'Email', description: 'The Atlassian account that owns the API token.', format: 'email' },
    token: {
      type: 'string', title: 'API token', writeOnly: true,
      description: 'Create one at id.atlassian.com/manage-profile/security/api-tokens. A scoped token limited to Jira issues and attachments, with a short expiry, is safest.',
    },
    tokenKind: {
      type: 'string', title: 'Token type', enum: ['classic', 'scoped'], default: 'classic',
      description: 'Scoped tokens call api.atlassian.com instead of your site.',
    },
    // Filled in by checkConfig when you connect.
    cloudId: {
      type: 'string', title: 'Cloud ID', description: 'Filled in from your site when you connect.',
      'x-show-if': { field: 'tokenKind', equals: 'scoped' },
    },
    project: { type: 'string', title: 'Project', 'x-options': true, 'x-depends': ['site', 'email', 'token', 'tokenKind'] },
    issueType: { type: 'string', title: 'Issue type', 'x-options': true, 'x-depends': ['project'] },
    assignee: {
      type: 'string', title: 'Default assignee', 'x-options': true, 'x-depends': ['project'], 'x-empty': 'Project default',
      description: 'Who new issues are assigned to. You can change it for each note.',
    },
    fieldValues: {
      type: 'string', title: 'Required fields', 'x-map': true, 'x-options': true, 'x-depends': ['project', 'issueType'],
      description: 'Fields this issue type requires that have no default.',
    },
    labels: { type: 'string', title: 'Labels', default: 'agentic-ui', description: 'Comma separated. The site\'s environment label is added too.' },
    perBatch: { type: 'boolean', title: 'One issue per batch', default: false, description: 'Off: one issue per note. On: one issue for the whole batch, for small polish passes.' },
    showTeam: {
      type: 'boolean', title: 'Show the team\'s issues on the page', default: true,
      description: 'Pins for open issues anyone filed with the extension from the same site, in this project.',
    },
    reviewStatus: {
      type: 'string', title: 'Review status', 'x-options': true, 'x-depends': ['project'], 'x-empty': 'Find it by name',
      description: 'Where an issue waits once its fix is deployed, for its reporter to check. Empty: the first In Progress status named like "In Review", "QA" or "Testing".',
    },
  },
  required: ['site', 'email', 'token', 'project', 'issueType'],
};

/**
 * A per-note assignee chosen in the note's popover, stored under `extensions.jiraAssignee`.
 * An empty accountId means "Unassigned"; no entry means the default assignee.
 */
export interface JiraAssignee { accountId: string; displayName?: string }

export const ASSIGNEE_KEY = 'jiraAssignee';

/** Stored on each annotation under `extensions.jira`. */
export interface JiraLink {
  key: string;
  url: string;
  attachments: 'pending' | 'done' | 'failed';
}

export interface JiraHandlerOptions {
  /** Settings for the npm package. The extension passes them per send in `ctx.config` instead. */
  config?: Partial<JiraConfig>;
  label?: string;
  /** Replaceable in tests. */
  fetch?: typeof fetch;
  /** Delay between attachment retries, in ms. */
  retryDelayMs?: number;
}

export const SUMMARY_MAX = ISSUE_TITLE_MAX;
/** Jira rejects descriptions over 32,767 characters. Measured on the ADF JSON, which is always longer than the text. */
export const DESCRIPTION_MAX = 32_000;
/** Fields the handler fills itself, so they are never asked for. */
const HANDLED_FIELDS = new Set(['summary', 'description', 'project', 'issuetype', 'reporter', 'labels', 'attachment', 'assignee']);

export class JiraError extends Error {
  constructor(
    readonly status: number, message: string, readonly fieldErrors: Record<string, string> = {},
    /** 'scope': a scoped token without a scope the call needs. */
    readonly reason?: 'scope',
  ) { super(message); }
}

/**
 * The issue property holding where each note points (page, element, anchors), so anyone
 * on the same site can see the issue as a pin. Not shown in Jira's UI.
 */
export const NOTE_PROPERTY = 'agentic-ui';
/** Jira caps an issue property at 32 KB. */
const PROPERTY_MAX = 30_000;

/** Status names that read as "deployed, waiting to be checked", for a project with no review status set. */
const REVIEW_NAME = /review|\bqa\b|test|verif/i;
const PAST: Record<string, string> = { start: 'started', review: 'moved to review', resolve: 'resolved', reopen: 'sent back' };

/** The status is where a deployed fix waits for its reporter. */
/** A file name for a screenshot taken now, e.g. not-fixed-2026-12-01-1630.webp. */
function stampedName(prefix: string, ext: string): string {
  const d = new Date();
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${prefix}-${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}.${ext}`;
}

export function isReviewStatus(c: Pick<JiraConfig, 'reviewStatus'>, name: string | undefined): boolean {
  if (!name) return false;
  return c.reviewStatus ? name.trim().toLowerCase() === c.reviewStatus.trim().toLowerCase() : REVIEW_NAME.test(name);
}

/** The flow stage of a status: its category, with In Progress split into being fixed and in review. */
export function stageOf(c: Pick<JiraConfig, 'reviewStatus'>, status: { name?: string; statusCategory?: { key?: string } } | undefined): TeamStage | undefined {
  const cat = status?.statusCategory?.key;
  if (cat === 'new') return 'todo';
  if (cat === 'done') return 'done';
  if (cat === 'indeterminate') return isReviewStatus(c, status?.name) ? 'review' : 'progress';
  return undefined;
}

/** Notes in the description's "Agent context" JSON, for issues filed before the issue property existed. */
export function notesFromDescription(desc: unknown): Annotation[] {
  const out: Annotation[] = [];
  const walk = (n: unknown): void => {
    if (!n || typeof n !== 'object') return;
    const node = n as { type?: string; content?: unknown[]; text?: string };
    if (node.type === 'codeBlock') {
      out.push(...notesFromJson((node.content ?? []).map((c) => (c as { text?: string }).text ?? '').join('')));
      return;
    }
    node.content?.forEach(walk);
  };
  walk(desc);
  return out;
}

const NEW_TOKEN_URL = 'https://id.atlassian.com/manage-profile/security/api-tokens';

function siteUrl(site: string): string {
  return site.trim().replace(/\/+$/, '');
}

/** The REST base: the site for classic tokens, the API gateway for scoped tokens. */
export function apiBase(c: Pick<JiraConfig, 'site' | 'tokenKind' | 'cloudId'>): string {
  if (c.tokenKind === 'scoped') {
    if (!c.cloudId) throw new JiraError(0, 'Scoped tokens need the cloud ID. Open settings to look it up from your site.');
    return `https://api.atlassian.com/ex/jira/${c.cloudId}`;
  }
  return siteUrl(c.site);
}

function basic(email: string, token: string): string {
  const bytes = new TextEncoder().encode(`${email}:${token}`);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return `Basic ${btoa(bin)}`;
}

export function labelsFor(config: Pick<JiraConfig, 'labels'>, a: Annotation): string[] {
  // Jira labels can't contain spaces.
  return [...new Set(issueLabels(config.labels, a.build?.env).map((l) => l.replace(/\s+/g, '-')))];
}

/** The issue description: comment, details, then the annotation JSON in a collapsed "Agent context" section. */
export function descriptionFor(batch: Annotation[]): AdfDoc {
  const build = (dropStyles: boolean, includeJson: boolean): AdfDoc => {
    const content: AdfNode[] = [];
    if (batch.length === 1) {
      const a = batch[0]!;
      content.push(paragraph(noteLead(a)), ...markdownToAdf(issueDetails(a)));
    } else {
      batch.forEach((a, i) => {
        content.push(...markdownToAdf(`### ${batchHeading(a, i)}`), paragraph(noteLead(a)), ...markdownToAdf(issueDetails(a, i + 1).split('\n').slice(1).join('\n')));
      });
    }
    content.push(expand(AGENT_CONTEXT_TITLE, includeJson ? [codeBlock(JSON.stringify(batchJson(batch, dropStyles), null, 2), 'json')] : [paragraph(JSON_TOO_LARGE)]));
    return doc(content);
  };
  for (const [dropStyles, includeJson] of [[false, true], [true, true], [true, false]] as const) {
    const d = build(dropStyles, includeJson);
    if (JSON.stringify(d).length <= DESCRIPTION_MAX) return d;
  }
  return build(true, false);
}

/** Converts a form value to what Jira expects for the field's type. */
export function fieldValue(schema: { type?: string; items?: string } | undefined, raw: string): unknown {
  const v = raw.trim();
  if (v.startsWith('{') || v.startsWith('[')) {
    try { return JSON.parse(v); } catch { /* use as text */ }
  }
  switch (schema?.type) {
    case 'number': return Number(v);
    case 'option': return { value: v };
    case 'priority': case 'component': case 'version': return { name: v };
    case 'user': return { accountId: v };
    case 'array': {
      const parts = v.split(',').map((p) => p.trim()).filter(Boolean);
      if (schema.items === 'option') return parts.map((p) => ({ value: p }));
      if (schema.items === 'component' || schema.items === 'version') return parts.map((p) => ({ name: p }));
      return parts;
    }
    default: return v;
  }
}

const heading = (text: string): AdfNode => ({ type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text }] });
const items = (lines: string[]) => lines.map((t) => ({ type: 'listItem' as const, content: [paragraph(t)] }));


/** The issue description for a flow: the user's text, the steps, the problems, then what was recorded. */
export function flowDescription(f: FlowIssue): AdfDoc {
  const { text, steps, problems, facts } = flowSections(f);
  const content: AdfNode[] = [
    ...(text ? markdownToAdf(truncate(text, DESCRIPTION_MAX / 4)) : []),
    ...(steps.length ? [heading('Steps'), { type: 'orderedList' as const, content: items(steps) }] : []),
    ...(problems ? [
      heading(problems.heading),
      { type: 'bulletList' as const, content: items(problems.lines) },
      ...(problems.more ? [paragraph(problems.more)] : []),
    ] : []),
    heading('Recorded flow'),
    { type: 'bulletList', content: items(facts) },
  ];
  return doc(content);
}

interface CreateMetaField { fieldId?: string; key?: string; name: string; required: boolean; hasDefaultValue?: boolean; schema?: { type?: string; items?: string } }

export function jira(options: JiraHandlerOptions = {}): Handler & {
  /**
   * The project's open issues filed from `origin` (a site's origin), as read-only notes: the
   * unassigned ones, and the ones the user is assigned to or reported.
   */
  teamNotes(config: Record<string, unknown>, origin: string): Promise<TeamNote[]>;
  /**
   * Takes a teammate's issue: checks it in Jira now and assigns it to the user if it is still open
   * and nobody has it. Its status stays. Of two people picking at once, one keeps it.
   */
  pick(config: Record<string, unknown>, key: string): Promise<TeamActionResult>;
  /** Gives back an issue the user picked: unassigns it, and moves it back to To Do if it was In Progress. */
  release(config: Record<string, unknown>, key: string): Promise<TeamActionResult>;
  /** The assignee starts on it (sent to a coding agent): To Do moves to In Progress. */
  start(config: Record<string, unknown>, key: string): Promise<TeamActionResult>;
  /** The assignee deployed the fix: moves it to the review status, for the reporter to check. */
  review(config: Record<string, unknown>, key: string): Promise<TeamActionResult>;
  /** The reporter checked the fix: moves it to Done, from any open status. */
  resolve(config: Record<string, unknown>, key: string): Promise<TeamActionResult>;
  /** The reporter found it not fixed: comments the reason and moves it back to In Progress, same assignee. */
  /** `screenshot` (a data: URL) is attached to the issue and named in the comment. */
  reopen(config: Record<string, unknown>, key: string, reason: string, screenshot?: string): Promise<TeamActionResult>;
  /** The statuses the issue can move to from where it is now (its workflow's transitions). */
  statuses(config: Record<string, unknown>, key: string): Promise<TeamStatusList>;
  /** Moves the issue with one of the transitions `statuses` gave. Anyone Jira lets can do it. */
  setStatus(config: Record<string, unknown>, key: string, transition: string): Promise<TeamActionResult>;
  /** Creates the issue's attachments again, for an issue whose upload failed. */
  retryAttachments(a: Annotation, config: Partial<JiraConfig>): Promise<AnnotationResult>;
  /** Files a recorded flow as one issue with the video attached. Throws JiraError when the issue can't be created. */
  fileFlow(f: FlowIssue, config: Record<string, unknown>): Promise<FlowFiled>;
} {
  const doFetch = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const retryDelay = options.retryDelayMs ?? 1000;

  function settings(given: Record<string, unknown> | undefined): JiraConfig {
    const v = validateConfig(JIRA_CONFIG_SCHEMA, { ...options.config, ...given });
    if (!v.ok) {
      const names = Object.keys(v.errors);
      throw new JiraError(0, `Jira settings are incomplete: ${Object.values(v.errors).join(' ')}`, Object.fromEntries(names.map((n) => [n, v.errors[n]!])));
    }
    return v.value as unknown as JiraConfig;
  }

  async function call<T>(c: Pick<JiraConfig, 'site' | 'email' | 'token' | 'tokenKind' | 'cloudId'>, method: string, path: string, body?: unknown, extraHeaders: Record<string, string> = {}): Promise<T> {
    const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
    let res: Response;
    try {
      res = await doFetch(`${apiBase(c)}${path}`, {
        method,
        // Never mix in the user's logged-in Jira session.
        credentials: 'omit',
        headers: {
          authorization: basic(c.email, c.token),
          accept: 'application/json',
          ...(body !== undefined && !isForm ? { 'content-type': 'application/json' } : {}),
          ...extraHeaders,
        },
        ...(body !== undefined ? { body: isForm ? (body as FormData) : JSON.stringify(body) } : {}),
      });
    } catch (err) {
      throw new JiraError(0, `Couldn't reach Jira (${err instanceof Error ? err.message : String(err)}). Check the site address and your connection, and allow access to the site when Chrome asks.`);
    }
    const text = await res.text();
    let data: unknown = undefined;
    try { data = text ? JSON.parse(text) : undefined; } catch { data = undefined; }
    if (res.ok) return data as T;
    const d = (data ?? {}) as { errorMessages?: string[]; errors?: Record<string, string>; message?: string };
    if (res.status === 401) {
      // Atlassian's gateway answers a scoped token that lacks a scope with 401 too.
      if (/scope/i.test(d.message ?? '') || /scope/i.test(text)) {
        const scope = /\/myself|\/user\//.test(path) ? 'read:jira-user' : method === 'GET' ? 'read:jira-work' : 'write:jira-work';
        throw new JiraError(401, `The API token is missing the ${scope} scope. Create a scoped token with read:jira-work, write:jira-work and read:jira-user at ${NEW_TOKEN_URL}, and update it in settings.`, {}, 'scope');
      }
      const hint = c.tokenKind === 'scoped'
        ? ''
        : ' If you created a scoped token ("Create API token with scopes"), set Token type to scoped.';
      throw new JiraError(401, `Jira rejected the API token. Check the email matches the account that made the token.${hint} If the token has expired, create a new one at ${NEW_TOKEN_URL}.`);
    }
    if (res.status === 403) {
      throw new JiraError(403, `Jira refused the request (403)${d.errorMessages?.length ? `: ${d.errorMessages.join(' ')}` : ''}. Check that the account can create issues in this project${c.tokenKind === 'scoped' ? ' and that the token has the write:jira-work scope' : ''}.`);
    }
    const fieldErrors = d.errors ?? {};
    const parts = [...(d.errorMessages ?? []), ...Object.entries(fieldErrors).map(([f, m]) => `${f}: ${m}`)];
    throw new JiraError(res.status, `Jira returned ${res.status}${parts.length ? `: ${parts.join('; ')}` : d.message ? `: ${d.message}` : ''}.`, fieldErrors);
  }

  async function createMetaFields(c: JiraConfig): Promise<CreateMetaField[]> {
    const out: CreateMetaField[] = [];
    for (let startAt = 0; startAt < 1000;) {
      const page = await call<{ fields?: CreateMetaField[]; values?: CreateMetaField[]; total?: number; isLast?: boolean }>(
        c, 'GET', `/rest/api/3/issue/createmeta/${encodeURIComponent(c.project)}/issuetypes/${encodeURIComponent(c.issueType)}?maxResults=200&startAt=${startAt}`,
      );
      const list = page.fields ?? page.values ?? [];
      out.push(...list);
      startAt += list.length;
      if (list.length === 0 || page.isLast || (page.total !== undefined && startAt >= page.total)) break;
    }
    return out;
  }

  /** Values for fields this issue type requires, from settings, converted by type. */
  async function requiredFieldValues(c: JiraConfig): Promise<Record<string, unknown>> {
    const out: Record<string, unknown> = {};
    const extra = c.fieldValues ? (JSON.parse(c.fieldValues) as Record<string, string>) : {};
    if (Object.keys(extra).length === 0) return out;
    const meta = await createMetaFields(c).catch(() => [] as CreateMetaField[]);
    for (const [id, raw] of Object.entries(extra)) {
      if (raw === '' || raw === undefined) continue;
      const m = meta.find((f) => (f.fieldId ?? f.key) === id);
      out[id] = fieldValue(m?.schema, String(raw));
    }
    return out;
  }

  /** Builds the issue fields; required values from settings are converted by type. */
  async function issueFields(c: JiraConfig, batch: Annotation[]): Promise<Record<string, unknown>> {
    const first = batch[0]!;
    const fields: Record<string, unknown> = {
      project: { key: c.project },
      issuetype: { id: c.issueType },
      summary: batch.length === 1 ? issueTitle(first) : batchTitle(batch),
      description: descriptionFor(batch),
      labels: [...new Set(batch.flatMap((a) => labelsFor(c, a)))],
    };
    // The note's own choice wins over the default; for a batch issue, the first note's choice.
    const chosen = first.extensions?.[ASSIGNEE_KEY] as JiraAssignee | undefined;
    if (chosen) fields.assignee = chosen.accountId ? { accountId: chosen.accountId } : null;
    else if (c.assignee) fields.assignee = { accountId: c.assignee };
    // The severity the tester confirmed, as the team maps it to a Jira priority, wins over a default priority.
    const priority = first.report?.trackers?.jira;
    return { ...fields, ...(await requiredFieldValues(c)), ...(priority ? { priority: { name: priority } } : {}) };
  }

  /** Creates the issue; when Jira rejects the note's priority (not on the screen, or no such name), creates it without. */
  async function createIssue(c: JiraConfig, fields: Record<string, unknown>, fromNote: boolean): Promise<{ key: string }> {
    try {
      return await call<{ key: string }>(c, 'POST', '/rest/api/3/issue', { fields });
    } catch (err) {
      if (!fromNote || !(err instanceof JiraError) || !('priority' in err.fieldErrors)) throw err;
      const { priority: _p, ...rest } = fields;
      return call<{ key: string }>(c, 'POST', '/rest/api/3/issue', { fields: rest });
    }
  }

  /** The site's attachment size limit in bytes, or null when Jira doesn't say. Throws when attachments are off. */
  async function uploadLimit(c: JiraConfig): Promise<number | null> {
    const meta = await call<{ enabled?: boolean; uploadLimit?: number }>(c, 'GET', '/rest/api/3/attachment/meta').catch(() => null);
    if (meta?.enabled === false) throw new JiraError(0, 'Attachments are turned off on this Jira site.');
    return typeof meta?.uploadLimit === 'number' && meta.uploadLimit > 0 ? meta.uploadLimit : null;
  }

  /** The steps' screenshots and flow.json, in one upload. Best effort: the issue and video are what matter. */
  async function attachFlowFiles(c: JiraConfig, key: string, f: FlowIssue): Promise<boolean> {
    const form = new FormData();
    for (const file of flowFiles(f)) form.append('file', file.blob, file.name);
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await call(c, 'POST', `/rest/api/3/issue/${encodeURIComponent(key)}/attachments`, form, { 'x-atlassian-token': 'no-check' });
        return true;
      } catch (err) {
        if (err instanceof JiraError && (err.status === 401 || err.status === 403 || err.status === 413)) return false;
        if (attempt < 2) await new Promise((r) => setTimeout(r, retryDelay * (attempt + 1)));
      }
    }
    return false;
  }

  /** Files a recorded flow as one issue, with the video attached. */
  async function fileFlow(f: FlowIssue, raw: Record<string, unknown>): Promise<FlowFiled> {
    const c = settings(raw);
    const labels = [...new Set(issueLabels(c.labels, f.env).map((l) => l.replace(/\s+/g, '-')))];
    const fields: Record<string, unknown> = {
      project: { key: c.project },
      issuetype: { id: c.issueType },
      summary: flowTitle(f),
      description: flowDescription(f),
      labels,
      ...(c.assignee ? { assignee: { accountId: c.assignee } } : {}),
      ...(await requiredFieldValues(c)),
    };
    const { key } = await call<{ key: string }>(c, 'POST', '/rest/api/3/issue', { fields });
    const url = browse(c, key);
    // A replay without a video: its files are what's attached.
    if (!f.video) {
      const ok = await attachFlowFiles(c, key, f);
      return { key, url, attached: ok, message: ok ? `Filed ${key} with the replay.` : `Filed ${key}, but the replay couldn't be attached.` };
    }
    let limit: number | null;
    try { limit = await uploadLimit(c); } catch {
      return { key, url, attached: false, message: `Filed ${key}, but attachments are turned off on this Jira site, so the video wasn't attached.` };
    }
    const video = f.video;
    if (limit !== null && video.size > limit) {
      await attachFlowFiles(c, key, f);
      return { key, url, attached: false, message: `Filed ${key}, but the video (${megabytes(video.size)}) is over this Jira site's ${megabytes(limit)} attachment limit. Download it from the recording and attach a shorter one.` };
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const form = new FormData();
        form.append('file', video, f.fileName);
        await call(c, 'POST', `/rest/api/3/issue/${encodeURIComponent(key)}/attachments`, form, { 'x-atlassian-token': 'no-check' });
        const extras = await attachFlowFiles(c, key, f);
        return { key, url, attached: true, message: `Filed ${key} with the video${extras ? '' : ', but the step screenshots couldn\'t be attached'}.` };
      } catch (err) {
        if (err instanceof JiraError && (err.status === 401 || err.status === 403 || err.status === 413)) break;
        if (attempt < 2) await new Promise((r) => setTimeout(r, retryDelay * (attempt + 1)));
      }
    }
    await attachFlowFiles(c, key, f);
    return { key, url, attached: false, message: `Filed ${key}, but the video couldn't be attached. Download it from the recording and attach it by hand.` };
  }

  async function attach(c: JiraConfig, key: string, batch: Annotation[]): Promise<void> {
    const form = new FormData();
    for (const file of noteFiles(batch)) form.append('file', file.blob, file.name);
    await call(c, 'POST', `/rest/api/3/issue/${encodeURIComponent(key)}/attachments`, form, { 'x-atlassian-token': 'no-check' });
  }

  /** Attachments, retried so a flaky upload never leads to a second issue. */
  async function attachWithRetry(c: JiraConfig, key: string, batch: Annotation[]): Promise<boolean> {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await attach(c, key, batch);
        return true;
      } catch (err) {
        if (err instanceof JiraError && (err.status === 401 || err.status === 403)) return false;
        if (attempt < 2) await new Promise((r) => setTimeout(r, retryDelay * (attempt + 1)));
      }
    }
    return false;
  }

  const browse = (c: JiraConfig, key: string) => `${siteUrl(c.site)}/browse/${key}`;

  /** Stores where the notes point on the issue, for the team's pins. Best effort: filing never fails over it. */
  async function saveNoteProperty(c: JiraConfig, key: string, group: Annotation[]): Promise<void> {
    let notes = group.map(noteForIssue);
    // Too big (a long batch): keep the first notes that fit.
    while (notes.length > 1 && JSON.stringify(notes).length > PROPERTY_MAX) notes = notes.slice(0, -1);
    if (JSON.stringify(notes).length > PROPERTY_MAX) return;
    await call(c, 'PUT', `/rest/api/3/issue/${encodeURIComponent(key)}/properties/${NOTE_PROPERTY}`, { v: 1, notes }).catch(() => {});
  }

  interface JiraUser { accountId: string; displayName?: string }
  interface FoundIssue {
    key: string;
    fields: { summary?: string; status?: { name?: string; statusCategory?: { key?: string } }; assignee?: JiraUser | null; reporter?: JiraUser | null; description?: unknown };
    properties?: Record<string, { notes?: Annotation[] } | undefined>;
  }

  /**
   * The project's open issues filed with the extension from `origin`, as notes to pin on
   * its pages. Read with the user's own token, so Jira's permissions decide what they see.
   */
  async function teamNotes(raw: Record<string, unknown>, origin: string): Promise<TeamNote[]> {
    const c = settings(raw);
    const label = (c.labels || 'agentic-ui').split(',')[0]!.trim().replace(/\s+/g, '-') || 'agentic-ui';
    const quote = (s: string) => `"${s.replace(/["\\]/g, '')}"`;
    // Open, and free to pick, or the user's own: once picked, an issue is only for its assignee and reporter.
    const jql = `project = ${quote(c.project)} AND labels = ${quote(label)} AND statusCategory != Done`
      + ' AND (assignee is EMPTY OR assignee = currentUser() OR reporter = currentUser()) ORDER BY created DESC';
    const fields = ['summary', 'status', 'assignee', 'reporter'];
    const me = await myself(c).catch(() => null);
    const { issues = [] } = await call<{ issues?: FoundIssue[] }>(c, 'POST', '/rest/api/3/search/jql', { jql, maxResults: 100, fields, properties: [NOTE_PROPERTY] });
    // Issues filed before the property existed: read the note from the description instead.
    const older = issues.filter((i) => !i.properties?.[NOTE_PROPERTY]?.notes?.length).map((i) => i.key).slice(0, 50);
    const described = new Map<string, unknown>();
    if (older.length) {
      const r = await call<{ issues?: FoundIssue[] }>(c, 'POST', '/rest/api/3/search/jql', { jql: `key in (${older.join(',')})`, maxResults: older.length, fields: ['description'] }).catch(() => ({ issues: [] as FoundIssue[] }));
      for (const i of r.issues ?? []) described.set(i.key, i.fields.description);
    }
    const out: TeamNote[] = [];
    for (const i of issues) {
      const notes = i.properties?.[NOTE_PROPERTY]?.notes ?? notesFromDescription(described.get(i.key));
      const f = i.fields;
      const stage = stageOf(c, f.status);
      const lines = [
        `Assignee: ${f.assignee?.displayName ?? 'Unassigned'}`,
        ...(f.reporter?.displayName ? [`Reported by ${f.reporter.displayName}`] : []),
      ];
      for (const a of notes) {
        let from = '';
        try { from = new URL(a.page.url).origin; } catch { continue; }
        if (from !== origin) continue;
        out.push({
          annotation: a, key: i.key, url: browse(c, i.key),
          status: f.status?.name ?? 'Open', done: f.status?.statusCategory?.key === 'done', lines,
          source: 'jira',
          ...(stage ? { stage } : {}),
          assignee: f.assignee ? person(f.assignee) : null,
          ...(f.reporter ? { reporter: person(f.reporter) } : {}),
          ...(me ? { yours: { assignee: f.assignee?.accountId === me.accountId, reporter: f.reporter?.accountId === me.accountId } } : {}),
        });
      }
    }
    return out;
  }

  const person = (u: JiraUser) => ({ id: u.accountId, name: u.displayName ?? u.accountId });

  /** Who the token belongs to, per site and token. */
  const selves = new Map<string, Promise<JiraUser>>();
  function myself(c: JiraConfig): Promise<JiraUser> {
    const k = `${c.site}|${c.email}|${c.token}`;
    let hit = selves.get(k);
    if (!hit) {
      hit = call<JiraUser>(c, 'GET', '/rest/api/3/myself');
      hit.catch(() => selves.delete(k));
      selves.set(k, hit);
    }
    return hit;
  }

  interface Transition { id: string; name: string; to?: { name?: string; statusCategory?: { key?: string } } }

  /**
   * Moves the issue to the first status it can go to in the stage: To Do, In Progress (not the
   * review status), the review status, or Done. Returns its name, or null when there's no such move.
   */
  async function moveTo(c: JiraConfig, key: string, stage: TeamStage): Promise<string | null> {
    const k = encodeURIComponent(key);
    const { transitions = [] } = await call<{ transitions?: Transition[] }>(c, 'GET', `/rest/api/3/issue/${k}/transitions`);
    const t = transitions.find((x) => x.to && stageOf(c, x.to) === stage);
    if (!t) return null;
    await call(c, 'POST', `/rest/api/3/issue/${k}/transitions`, { transition: { id: t.id } });
    return t.to?.name ?? t.name;
  }

  /**
   * Who holds the issue: the last person it was assigned to while nobody had it. Jira can't
   * assign only-if-unassigned, so two picks at once can both write; the history says who was first.
   */
  async function claimant(c: JiraConfig, key: string): Promise<JiraUser | null> {
    type Change = { items?: Array<{ field?: string; fieldId?: string; from?: string | null; to?: string | null; toString?: string | null }> };
    const k = encodeURIComponent(key);
    let page = await call<{ values?: Change[]; total?: number; startAt?: number }>(c, 'GET', `/rest/api/3/issue/${k}/changelog?maxResults=100`);
    // Oldest first: when there's more than a page, the end is what matters.
    if ((page.total ?? 0) > (page.values?.length ?? 0)) {
      page = await call(c, 'GET', `/rest/api/3/issue/${k}/changelog?maxResults=100&startAt=${Math.max(0, page.total! - 100)}`);
    }
    let found: JiraUser | null = null;
    for (const h of page.values ?? []) {
      for (const it of h.items ?? []) {
        if ((it.fieldId ?? it.field) !== 'assignee') continue;
        if (!it.from && it.to) found = { accountId: it.to, ...(it.toString ? { displayName: it.toString } : {}) };
        else if (!it.to) found = null;
      }
    }
    return found;
  }

  async function issueNow(c: JiraConfig, key: string): Promise<FoundIssue> {
    return call<FoundIssue>(c, 'GET', `/rest/api/3/issue/${encodeURIComponent(key)}?fields=status,assignee,reporter`);
  }

  const assign = (c: JiraConfig, key: string, accountId: string | null) =>
    call(c, 'PUT', `/rest/api/3/issue/${encodeURIComponent(key)}/assignee`, { accountId });

  function actionFailure(err: unknown, what: string): TeamActionResult {
    const e = err instanceof JiraError ? err : new JiraError(0, err instanceof Error ? err.message : String(err));
    if (e.status === 404) return { ok: false, message: `${what}: the issue is gone, or you can't see it.` };
    if (e.status === 403) return { ok: false, message: `${what}: Jira refused (403). You need the Assign issues permission in the project.` };
    return { ok: false, message: `${what}: ${e.message}` };
  }

  async function pick(raw: Record<string, unknown>, key: string): Promise<TeamActionResult> {
    let c: JiraConfig;
    try { c = settings(raw); } catch (err) { return { ok: false, message: (err as Error).message }; }
    try {
      const user = await myself(c);
      const now = await issueNow(c, key);
      const f = now.fields;
      if (f.status?.statusCategory?.key === 'done') return { ok: false, message: `${key} is already ${f.status.name ?? 'done'}.` };
      if (f.assignee && f.assignee.accountId !== user.accountId) return { ok: false, message: `${f.assignee.displayName ?? 'Someone'} already picked ${key}.` };
      if (!f.assignee) {
        await assign(c, key, user.accountId);
        const first = await claimant(c, key);
        if (first && first.accountId !== user.accountId) {
          // Someone picked it a moment earlier: give it back to them.
          await assign(c, key, first.accountId).catch(() => {});
          return { ok: false, message: `${first.displayName ?? 'Someone'} picked ${key} just before you.` };
        }
      }
      return { ok: true, message: `You picked ${key}.` };
    } catch (err) {
      return actionFailure(err, `Couldn't pick ${key}`);
    }
  }

  async function release(raw: Record<string, unknown>, key: string): Promise<TeamActionResult> {
    let c: JiraConfig;
    try { c = settings(raw); } catch (err) { return { ok: false, message: (err as Error).message }; }
    try {
      const user = await myself(c);
      const f = (await issueNow(c, key)).fields;
      if (f.assignee?.accountId !== user.accountId) {
        return { ok: false, message: f.assignee ? `${key} is ${f.assignee.displayName ?? 'someone else'}'s now, not yours.` : `${key} isn't assigned to anyone.` };
      }
      await assign(c, key, null);
      if (stageOf(c, f.status) !== 'progress') return { ok: true, message: `You released ${key}. Anyone on the team can pick it now.` };
      const to = await moveTo(c, key, 'todo').catch(() => null);
      return { ok: true, message: `You released ${key}${to ? ` and moved it back to ${to}` : ''}. Anyone on the team can pick it now.` };
    } catch (err) {
      return actionFailure(err, `Couldn't release ${key}`);
    }
  }

  /**
   * Moves an issue on in the flow, after checking it in Jira now: only its assignee (`by`) or its
   * reporter may, and only from the stages in `from`. Says what happened, in the words of `done`.
   */
  async function step(
    raw: Record<string, unknown>, key: string, opts: {
      by: 'assignee' | 'reporter'; from: TeamStage[]; to: TeamStage; what: string;
      done: (to: string) => string; before?: (c: JiraConfig) => Promise<void>;
    },
  ): Promise<TeamActionResult> {
    let c: JiraConfig;
    try { c = settings(raw); } catch (err) { return { ok: false, message: (err as Error).message }; }
    try {
      const user = await myself(c);
      const f = (await issueNow(c, key)).fields;
      const who = opts.by === 'assignee' ? f.assignee : f.reporter;
      if (who?.accountId !== user.accountId) {
        return { ok: false, message: opts.by === 'assignee'
          ? `${key} isn't assigned to you${f.assignee ? `: ${f.assignee.displayName ?? 'someone else'} has it` : ''}.`
          : `Only ${f.reporter?.displayName ?? 'the person who filed it'} can ${opts.what} ${key}.` };
      }
      const now = stageOf(c, f.status);
      // Already there: nothing to do, except for a reopen, whose reason would be lost.
      if (now === opts.to && !opts.before) return { ok: true, message: `${key} is already ${f.status?.name ?? opts.to}.` };
      if (now && !opts.from.includes(now)) return { ok: false, message: `${key} is ${f.status?.name ?? now}, so it can't be ${PAST[opts.what] ?? opts.what} now.` };
      await opts.before?.(c);
      const to = await moveTo(c, key, opts.to);
      if (!to) {
        return { ok: false, message: opts.to === 'review'
          ? `${key}'s workflow has no ${c.reviewStatus ? `move to ${c.reviewStatus}` : 'review status (such as "In Review" or "QA")'} from ${f.status?.name ?? 'here'}. Choose the review status in the site's Jira settings.`
          : `${key}'s workflow has no move to ${opts.to === 'done' ? 'Done' : 'In Progress'} from ${f.status?.name ?? 'here'}.` };
      }
      return { ok: true, message: opts.done(to) };
    } catch (err) {
      return actionFailure(err, `Couldn't ${opts.what} ${key}`);
    }
  }

  const start = (raw: Record<string, unknown>, key: string) => step(raw, key, {
    by: 'assignee', from: ['todo'], to: 'progress', what: 'start', done: (to) => `${key} is ${to} now.`,
  });
  const review = (raw: Record<string, unknown>, key: string) => step(raw, key, {
    by: 'assignee', from: ['todo', 'progress'], to: 'review', what: 'review', done: (to) => `${key} is ${to} now: its reporter can check the fix.`,
  });
  const resolve = (raw: Record<string, unknown>, key: string) => step(raw, key, {
    by: 'reporter', from: ['todo', 'progress', 'review'], to: 'done', what: 'resolve', done: (to) => `${key} is ${to}.`,
  });
  // A screenshot of the page now goes on the issue first, best effort, and the comment names it.
  const reopen = (raw: Record<string, unknown>, key: string, reason: string, screenshot?: string) => {
    let attached: string | null = null;
    let failed = false;
    return step(raw, key, {
      by: 'reporter', from: ['review'], to: 'progress', what: 'reopen',
      done: (to) => `${key} is back in ${to}, with your reason${attached ? ' and a screenshot' : ''} as a comment.${failed ? ' The screenshot couldn\'t be attached.' : ''}`,
      before: async (c) => {
        const shot = screenshot ? decodeDataUrl(screenshot) : null;
        if (shot) {
          const name = stampedName('not-fixed', shot.ext);
          try {
            const form = new FormData();
            form.append('file', new Blob([shot.bytes as BlobPart], { type: shot.type }), name);
            await call(c, 'POST', `/rest/api/3/issue/${encodeURIComponent(key)}/attachments`, form, { 'x-atlassian-token': 'no-check' });
            attached = name;
          } catch {
            failed = true;
          }
        }
        const text = reason.trim();
        await call(c, 'POST', `/rest/api/3/issue/${encodeURIComponent(key)}/comment`, { body: doc([
          paragraph(`Not fixed: ${text || 'no reason given.'}`),
          ...(attached ? [paragraph(`Screenshot of the page now: ${attached} (attached).`)] : []),
        ]) });
      },
    });
  };

  async function statuses(raw: Record<string, unknown>, key: string): Promise<TeamStatusList> {
    let c: JiraConfig;
    try { c = settings(raw); } catch (err) { return { ok: false, message: (err as Error).message }; }
    try {
      const k = encodeURIComponent(key);
      const [{ fields: f }, { transitions = [] }] = await Promise.all([
        issueNow(c, key),
        call<{ transitions?: Transition[] }>(c, 'GET', `/rest/api/3/issue/${k}/transitions`),
      ]);
      const current = f.status?.name ?? '';
      const seen = new Set<string>();
      const options = transitions
        .filter((t) => (t.to?.name ?? t.name) !== current)
        .filter((t) => { const n = t.to?.name ?? t.name; if (seen.has(n)) return false; seen.add(n); return true; })
        .map((t) => { const stage = t.to ? stageOf(c, t.to) : undefined; return { id: t.id, name: t.to?.name ?? t.name, ...(stage ? { stage } : {}) }; });
      return { ok: true, current, options };
    } catch (err) {
      return { ok: false, message: actionFailure(err, `Couldn't read ${key}'s statuses`).message };
    }
  }

  async function setStatus(raw: Record<string, unknown>, key: string, transition: string): Promise<TeamActionResult> {
    let c: JiraConfig;
    try { c = settings(raw); } catch (err) { return { ok: false, message: (err as Error).message }; }
    try {
      const k = encodeURIComponent(key);
      const { transitions = [] } = await call<{ transitions?: Transition[] }>(c, 'GET', `/rest/api/3/issue/${k}/transitions`);
      const t = transitions.find((x) => x.id === transition);
      if (!t) return { ok: false, message: `${key} can't make that move any more: its status changed. Open the menu again.` };
      await call(c, 'POST', `/rest/api/3/issue/${k}/transitions`, { transition: { id: t.id } });
      return { ok: true, message: `${key} is ${t.to?.name ?? t.name} now.` };
    } catch (err) {
      const e = err instanceof JiraError ? err : null;
      if (e?.status === 403) return { ok: false, message: `Couldn't move ${key}: Jira refused (403). You need the Transition issues permission in the project.` };
      if (e?.status === 400) return { ok: false, message: `Couldn't move ${key}: ${e.message}. The move may ask for fields only Jira's own screen has.` };
      return actionFailure(err, `Couldn't move ${key}`);
    }
  }

  /** Every Jira Cloud site answers this public endpoint without auth. */
  async function lookupCloudId(site: string): Promise<string> {
    let res: Response;
    try {
      res = await doFetch(`${siteUrl(site)}/_edge/tenant_info`, { credentials: 'omit' });
    } catch {
      throw new JiraError(0, `Couldn't reach ${site}. Check the address, and allow access to the site when Chrome asks.`);
    }
    if (!res.ok) throw new JiraError(res.status, `Couldn't look up the cloud ID for ${site} (HTTP ${res.status}). Check the site address.`);
    return ((await res.json()) as { cloudId: string }).cloudId;
  }

  /** People who can be assigned issues in the project, active human accounts only. */
  async function assignableUsers(c: JiraConfig): Promise<ConfigOption[]> {
    const users = await call<Array<{ accountId: string; displayName: string; active?: boolean; accountType?: string }>>(
      c, 'GET', `/rest/api/3/user/assignable/search?project=${encodeURIComponent(c.project)}&maxResults=200`,
    );
    return users
      .filter((u) => u.active !== false && (u.accountType ?? 'atlassian') === 'atlassian')
      .map((u) => ({ value: u.accountId, label: u.displayName }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }

  function existing(a: Annotation): JiraLink | undefined {
    const j = a.extensions?.jira as JiraLink | undefined;
    return j && typeof j.key === 'string' ? j : undefined;
  }

  function failure(err: unknown, total: number, done = 0): HandlerResult {
    const e = err instanceof JiraError ? err : new JiraError(0, err instanceof Error ? err.message : String(err));
    // Point the settings form at what to fix: its own fields, the token, or the required Jira fields.
    const errorFields = Object.keys(e.fieldErrors);
    const fields = e.status === 0
      ? errorFields
      : e.status === 401 ? ['token']
        : errorFields.includes('assignee') ? ['assignee']
          : errorFields.some((f) => !HANDLED_FIELDS.has(f)) ? ['fieldValues'] : [];
    const settingsProblem = (e.status === 0 && errorFields.length > 0) || e.status === 401 || e.status === 403 || (e.status === 400 && errorFields.length > 0);
    const prefix = done > 0 ? `Created ${done} of ${total} issues, then: ` : '';
    return { ok: false, message: prefix + e.message, ...(settingsProblem ? { fix: 'settings' as const } : {}), ...(fields.length ? { fields } : {}) };
  }

  return {
    name: 'jira',
    label: options.label ?? 'Send to Jira',
    schemaVersions: [1],
    twoWay: false,
    files: true,
    configSchema: JIRA_CONFIG_SCHEMA,

    async configOptions(field: string, raw: Record<string, unknown>): Promise<ConfigOption[]> {
      const c = { ...options.config, ...raw } as JiraConfig;
      c.tokenKind = c.tokenKind || 'classic';
      if (field === 'cloudId') {
        const cloudId = await lookupCloudId(c.site);
        return [{ value: cloudId, label: cloudId }];
      }
      if (field === 'assignee') return assignableUsers(c);
      if (field === 'reviewStatus') {
        const types = await call<Array<{ statuses?: Array<{ name: string; statusCategory?: { key?: string } }> }>>(c, 'GET', `/rest/api/3/project/${encodeURIComponent(c.project)}/statuses`);
        const names = new Set<string>();
        for (const t of types) for (const st of t.statuses ?? []) if (st.statusCategory?.key === 'indeterminate') names.add(st.name);
        return [...names].sort((a, b) => a.localeCompare(b)).map((n) => ({ value: n, label: n }));
      }
      if (field === 'project') {
        const out: ConfigOption[] = [];
        for (let startAt = 0; startAt < 2000;) {
          const page = await call<{ values: Array<{ key: string; name: string }>; isLast?: boolean }>(c, 'GET', `/rest/api/3/project/search?maxResults=100&orderBy=name&action=create&startAt=${startAt}`);
          out.push(...page.values.map((p) => ({ value: p.key, label: `${p.name} (${p.key})` })));
          startAt += page.values.length;
          if (page.isLast !== false || page.values.length === 0) break;
        }
        return out;
      }
      if (field === 'issueType') {
        const page = await call<{ issueTypes?: Array<{ id: string; name: string; subtask?: boolean }>; values?: Array<{ id: string; name: string; subtask?: boolean }> }>(
          c, 'GET', `/rest/api/3/issue/createmeta/${encodeURIComponent(c.project)}/issuetypes?maxResults=100`,
        );
        return (page.issueTypes ?? page.values ?? []).filter((t) => !t.subtask).map((t) => ({ value: t.id, label: t.name }));
      }
      if (field === 'fieldValues') {
        const fields = await createMetaFields(c);
        return fields
          .filter((f) => f.required && !f.hasDefaultValue && !HANDLED_FIELDS.has(f.fieldId ?? f.key ?? ''))
          .map((f) => ({ value: f.fieldId ?? f.key!, label: f.name }));
      }
      return [];
    },

    async checkConfig(raw: Record<string, unknown>): Promise<ConfigCheck> {
      const c = { ...options.config, ...raw } as JiraConfig;
      c.tokenKind = c.tokenKind || 'classic';
      const missing = (['site', 'email', 'token'] as const).filter((k) => !c[k]);
      if (missing.length) return { ok: false, message: `Fill in ${missing.map((m) => JIRA_CONFIG_SCHEMA.properties[m]!.title).join(', ')} first.` };
      try {
        const found: Record<string, unknown> = {};
        if (c.tokenKind === 'scoped' && !c.cloudId) found.cloudId = c.cloudId = await lookupCloudId(c.site);
        const extra = Object.keys(found).length ? { config: found } : {};
        try {
          const me = await call<{ displayName?: string; emailAddress?: string }>(c, 'GET', '/rest/api/3/myself');
          return { ok: true, message: `Connected as ${me.displayName ?? me.emailAddress ?? c.email}.`, ...extra };
        } catch (err) {
          // Reading your name needs read:jira-user. Without it, check access with what filing issues needs.
          if (!(err instanceof JiraError && err.reason === 'scope')) throw err;
          await call(c, 'GET', '/rest/api/3/project/search?maxResults=1');
          return { ok: true, message: 'Connected. Add the read:jira-user scope to your token to choose assignees.', ...extra };
        }
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    },

    async send(batch: Annotation[], ctx: HandlerContext): Promise<HandlerResult> {
      let c: JiraConfig;
      try { c = settings(ctx.config); } catch (err) { return failure(err, batch.length); }
      const results: AnnotationResult[] = [];
      const report = async (r: AnnotationResult) => { results.push(r); await ctx.onResult?.(r); };

      // Already filed (e.g. a batch interrupted after creating the issue): never create a second one.
      const fresh: Annotation[] = [];
      for (const a of batch) {
        const j = existing(a);
        if (j) await report({ id: a.id, ok: true, link: j.url, extensions: { jira: j } });
        else fresh.push(a);
      }
      const groups = c.perBatch ? (fresh.length ? [fresh] : []) : fresh.map((a) => [a]);
      let created = 0;
      let attachFailures = 0;
      for (const group of groups) {
        let key: string;
        try {
          const fields = await issueFields(c, group);
          ({ key } = await createIssue(c, fields, !!group[0]!.report?.trackers?.jira));
        } catch (err) {
          const f = failure(err, groups.length, created);
          for (const a of groups.slice(groups.indexOf(group)).flat()) results.push({ id: a.id, ok: false, message: f.message! });
          return { ...f, results };
        }
        created++;
        const url = browse(c, key);
        // Saved before the attachments, so a retry after any failure skips this issue.
        for (const a of group) await report({ id: a.id, ok: true, link: url, extensions: { jira: { key, url, attachments: 'pending' } satisfies JiraLink } });
        const attached = await attachWithRetry(c, key, group);
        if (!attached) attachFailures++;
        await saveNoteProperty(c, key, group);
        for (const a of group) {
          const r = results.find((x) => x.id === a.id)!;
          r.extensions = { jira: { key, url, attachments: attached ? 'done' : 'failed' } satisfies JiraLink };
          await ctx.onResult?.(r);
        }
      }
      const keys = [...new Set(results.map((r) => (r.extensions?.jira as JiraLink | undefined)?.key).filter(Boolean))];
      const links = [...new Set(results.map((r) => r.link).filter((l): l is string => !!l))];
      const n = keys.length;
      return {
        ok: true,
        links,
        results,
        message: `Filed ${n} Jira issue${n === 1 ? '' : 's'}: ${keys.join(', ')}.${attachFailures ? ` ${attachFailures} couldn't get the screenshot attached; open the note to retry.` : ''}`,
      };
    },

    teamNotes,
    pick,
    release,
    start,
    review,
    resolve,
    reopen,
    statuses,
    setStatus,
    fileFlow,

    /** Swaps the issue's screenshot for the note's current one (or just removes it). Only for a note alone on its issue. */
    async reshoot(a: Annotation, ctx: HandlerContext): Promise<HandlerResult> {
      const j = existing(a);
      if (!j) return { ok: false, message: 'This note has no Jira issue yet.' };
      let c: JiraConfig;
      try { c = settings(ctx.config); } catch (err) { return failure(err, 1); }
      const k = encodeURIComponent(j.key);
      try {
        const { fields } = await call<{ fields: { attachment?: Array<{ id: string; filename?: string }> } }>(c, 'GET', `/rest/api/3/issue/${k}?fields=attachment`);
        const old = (fields.attachment ?? []).filter((x) => SCREENSHOT_FILE.test(x.filename ?? ''));
        // The new one first: if the upload fails, the issue still has the old one.
        const shot = noteFiles([a]).filter((f) => f.name.startsWith('screenshot'));
        if (shot.length) {
          const form = new FormData();
          for (const f of shot) form.append('file', f.blob, f.name);
          await call(c, 'POST', `/rest/api/3/issue/${k}/attachments`, form, { 'x-atlassian-token': 'no-check' });
        }
        for (const x of old) await call(c, 'DELETE', `/rest/api/3/attachment/${encodeURIComponent(x.id)}`);
        return { ok: true, links: [j.url], message: shot.length ? `Updated the screenshot on ${j.key}.` : `Removed the screenshot from ${j.key}.` };
      } catch (err) {
        const e = err instanceof JiraError ? err : new JiraError(0, err instanceof Error ? err.message : String(err));
        const message = e.status === 404 ? `${j.key} is gone from Jira, or you can no longer see it.`
          : e.status === 403 ? `Jira didn't let you change ${j.key}'s attachments: it needs the Create and Delete attachments permissions.`
            : `Couldn't change ${j.key}'s screenshot: ${e.message}`;
        return { ok: false, message };
      }
    },

    /** Deletes the notes' issues. An issue already gone counts as deleted; one Jira won't delete is kept, with its notes. */
    async unfile(batch: Annotation[], ctx: HandlerContext): Promise<HandlerResult> {
      let c: JiraConfig;
      try { c = settings(ctx.config); } catch (err) { return failure(err, batch.length); }
      const results: AnnotationResult[] = [];
      const deleted: string[] = [];
      const errors: string[] = [];
      const byKey = new Map<string, Annotation[]>();
      for (const a of batch) {
        const j = existing(a);
        if (!j) results.push({ id: a.id, ok: true });
        else byKey.set(j.key, [...(byKey.get(j.key) ?? []), a]);
      }
      for (const [key, notes] of byKey) {
        let message: string | undefined;
        try {
          await call(c, 'DELETE', `/rest/api/3/issue/${encodeURIComponent(key)}`);
          deleted.push(key);
        } catch (err) {
          const e = err instanceof JiraError ? err : new JiraError(0, err instanceof Error ? err.message : String(err));
          if (e.status === 404) deleted.push(key); // already deleted, or no longer visible to you
          else if (e.status === 403) message = `Jira didn't let you delete ${key}: it needs the Delete issues permission in the project. Ask a Jira admin, or delete it in Jira.`;
          else if (e.status === 400 && /subtask/i.test(e.message)) message = `${key} has subtasks, so it wasn't deleted. Delete it in Jira.`;
          else message = `Couldn't delete ${key}: ${e.message}`;
        }
        if (message) errors.push(message);
        for (const a of notes) results.push({ id: a.id, ok: !message, ...(message ? { message } : {}) });
      }
      const n = deleted.length;
      const done = n ? `Deleted ${n === 1 ? deleted[0] : `${n} Jira issues: ${deleted.join(', ')}`} in Jira.` : '';
      return { ok: errors.length === 0, results, message: [done, ...errors].filter(Boolean).join(' ') || 'Nothing to delete in Jira.' };
    },

    /** Rewrites the notes' issues (title, description, priority) from the notes as they are now. */
    async refile(batch: Annotation[], ctx: HandlerContext): Promise<HandlerResult> {
      let c: JiraConfig;
      try { c = settings(ctx.config); } catch (err) { return failure(err, batch.length); }
      const results: AnnotationResult[] = [];
      const updated: string[] = [];
      const errors: string[] = [];
      const byKey = new Map<string, Annotation[]>();
      for (const a of batch) {
        const j = existing(a);
        if (!j) results.push({ id: a.id, ok: false, message: 'This note has no Jira issue yet.' });
        else byKey.set(j.key, [...(byKey.get(j.key) ?? []), a]);
      }
      for (const [key, notes] of byKey) {
        const first = notes[0]!;
        const fields: Record<string, unknown> = {
          summary: notes.length === 1 ? issueTitle(first) : batchTitle(notes),
          description: descriptionFor(notes),
        };
        const priority = first.report?.trackers?.jira;
        const put = (f: Record<string, unknown>) => call(c, 'PUT', `/rest/api/3/issue/${encodeURIComponent(key)}`, { fields: f });
        let message: string | undefined;
        try {
          try {
            await put(priority ? { ...fields, priority: { name: priority } } : fields);
          } catch (err) {
            // Priority not on the edit screen, or no such name: update the rest.
            if (!priority || !(err instanceof JiraError) || !('priority' in err.fieldErrors)) throw err;
            await put(fields);
          }
          updated.push(key);
          await saveNoteProperty(c, key, notes);
        } catch (err) {
          const e = err instanceof JiraError ? err : new JiraError(0, err instanceof Error ? err.message : String(err));
          message = e.status === 404 ? `${key} is gone from Jira, or you can no longer see it.`
            : e.status === 403 ? `Jira didn't let you edit ${key}: it needs the Edit issues permission in the project.`
              : `Couldn't update ${key}: ${e.message}`;
          errors.push(message);
        }
        for (const a of notes) results.push({ id: a.id, ok: !message, ...(message ? { message } : { link: existing(a)!.url }) });
      }
      const n = updated.length;
      const done = n ? `Updated ${updated.join(', ')} in Jira.` : '';
      return { ok: errors.length === 0 && results.every((r) => r.ok), results, message: [done, ...errors].filter(Boolean).join(' ') || 'Nothing to update in Jira.' };
    },

    async retryAttachments(a: Annotation, raw: Partial<JiraConfig>): Promise<AnnotationResult> {
      const j = existing(a);
      if (!j) return { id: a.id, ok: false, message: 'This note has no Jira issue yet.' };
      let c: JiraConfig;
      try { c = settings(raw as Record<string, unknown>); } catch (err) { return { id: a.id, ok: false, message: (err as Error).message }; }
      const ok = await attachWithRetry(c, j.key, [a]);
      return { id: a.id, ok: true, link: j.url, extensions: { jira: { ...j, attachments: ok ? 'done' : 'failed' } }, ...(ok ? {} : { message: `Couldn't attach the files to ${j.key}.` }) };
    },
  };
}
