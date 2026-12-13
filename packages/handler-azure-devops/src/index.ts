// Azure DevOps Services: each note (or batch) becomes a work item, with the screenshot
// and annotation.json attached. Signs in with a personal access token (PAT).

import {
  AGENT_CONTEXT_TITLE, batchHeading, noteLead, batchJson, batchTitle, flowFiles, flowSections, flowTitle, issueDetails, issueLabels, issueTitle,
  decodeDataUrl, JSON_TOO_LARGE, megabytes, noteFiles, SCREENSHOT_FILE, notesFromJson, truncate, validateConfig,
  type Annotation, type AnnotationResult, type ConfigCheck, type ConfigOption, type ConfigSchema, type FlowFiled, type FlowIssue,
  type Handler, type HandlerContext, type HandlerResult, type TeamActionResult, type TeamNote, type TeamPerson, type TeamStage, type TeamStatusList,
} from '@agentic-ui/core';
import { codeBlock, escapeHtml, heading, list, markdownToHtml, paragraph, preBlocks } from './html.js';

export { markdownToHtml, escapeHtml, preBlocks } from './html.js';

export interface AzureDevOpsConfig {
  org: string;                  // https://dev.azure.com/acme
  token: string;                // personal access token
  project: string;              // project name
  workItemType: string;         // e.g. Bug, Task, Issue
  areaPath?: string;            // e.g. Shop\Web; empty uses the project's default
  assignee?: string;            // default assignee's unique name (usually their email); empty leaves new items unassigned
  tags: string;                 // comma separated
  perBatch: boolean;
  fieldValues?: string;         // JSON object: required field reference name -> value
  showTeam?: boolean;           // show the team's open work items on the site's pages
  reviewState?: string;         // the state a deployed fix waits in for its reporter; empty uses the Resolved one
}

export const AZURE_DEVOPS_CONFIG_SCHEMA: ConfigSchema = {
  type: 'object',
  properties: {
    org: { type: 'string', title: 'Organization URL', description: 'For example https://dev.azure.com/acme', format: 'uri' },
    token: {
      type: 'string', title: 'Personal access token', writeOnly: true,
      description: 'Create one under User settings → Personal access tokens, with the scopes Work Items (Read & write) and Project and Team (Read), and a short expiry.',
    },
    project: { type: 'string', title: 'Project', 'x-options': true, 'x-depends': ['org', 'token'] },
    workItemType: { type: 'string', title: 'Work item type', 'x-options': true, 'x-depends': ['project'] },
    areaPath: { type: 'string', title: 'Area path', 'x-options': true, 'x-depends': ['project'], 'x-empty': 'Project default' },
    assignee: {
      type: 'string', title: 'Default assignee', 'x-options': true, 'x-depends': ['project'], 'x-empty': 'Unassigned',
      description: 'Who new work items are assigned to. You can change it for each note. People come from the project\'s teams.',
    },
    fieldValues: {
      type: 'string', title: 'Required fields', 'x-map': true, 'x-options': true, 'x-depends': ['project', 'workItemType'],
      description: 'Fields this work item type requires that have no default.',
    },
    tags: { type: 'string', title: 'Tags', default: 'agentic-ui', description: 'Comma separated. The site\'s environment is added too.' },
    perBatch: { type: 'boolean', title: 'One work item per batch', default: false, description: 'Off: one work item per note. On: one work item for the whole batch, for small polish passes.' },
    showTeam: {
      type: 'boolean', title: 'Show the team\'s work items on the page', default: true,
      description: 'Open work items filed from a site show as pins on its pages, for anyone with access to the project, until someone picks one. Then only they and the reporter see it.',
    },
    reviewState: {
      type: 'string', title: 'Review state', 'x-options': true, 'x-depends': ['project', 'workItemType'], 'x-empty': 'Resolved, or one named like review',
      description: 'Where a work item waits once its fix is deployed, for its reporter to check. Empty: the type\'s Resolved state, else an In Progress one named like "In Review", "QA" or "Testing".',
    },
  },
  required: ['org', 'token', 'project', 'workItemType'],
};

/**
 * A per-note assignee chosen in the note's popover, stored under `extensions.azureDevOpsAssignee`.
 * An empty uniqueName means "Unassigned"; no entry means the default assignee.
 */
export interface AzureDevOpsAssignee { uniqueName: string; displayName?: string }

export const ASSIGNEE_KEY = 'azureDevOpsAssignee';

/** Stored on each annotation under `extensions.azureDevOps`. */
export interface AzureDevOpsLink {
  id: number;
  url: string;
  attachments: 'pending' | 'done' | 'failed';
}

export const LINK_KEY = 'azureDevOps';

export interface AzureDevOpsHandlerOptions {
  /** Settings for the npm package. The extension passes them per send in `ctx.config` instead. */
  config?: Partial<AzureDevOpsConfig>;
  label?: string;
  /** Replaceable in tests. */
  fetch?: typeof fetch;
  /** Delay between attachment retries, in ms. */
  retryDelayMs?: number;
}

const API = 'api-version=7.1';
/** Our own cap on the description, so a huge batch doesn't make an unreadable work item. */
export const DESCRIPTION_MAX = 100_000;
/** The largest file we upload in one request; Azure DevOps wants bigger ones in chunks. */
export const UPLOAD_MAX = 60 * 1024 * 1024;
/** The rich text field Bugs show on their form instead of Description. */
export const REPRO_STEPS = 'Microsoft.VSTS.TCM.ReproSteps';

/** Fields the handler fills itself (or Azure DevOps does), so they are never asked for. */
const HANDLED_FIELDS = new Set([
  'System.Title', 'System.Description', REPRO_STEPS, 'System.Tags', 'System.AssignedTo', 'System.AreaPath', 'System.IterationPath',
  'System.State', 'System.Reason', 'System.TeamProject', 'System.WorkItemType', 'System.Id', 'System.Rev', 'System.CreatedBy',
  'System.CreatedDate', 'System.ChangedBy', 'System.ChangedDate', 'System.AuthorizedAs', 'System.AuthorizedDate', 'System.RevisedDate',
  'System.Watermark', 'System.NodeName', 'System.AreaId', 'System.IterationId', 'System.BoardColumn', 'System.BoardColumnDone', 'System.BoardLane',
]);

const SEVERITY_FIELD = 'Microsoft.VSTS.Common.Severity';

export class AzureDevOpsError extends Error {
  constructor(
    readonly status: number, message: string,
    /** Settings fields the error is about: this handler's own fields, or 'fieldValues' / 'assignee'. */
    readonly fields: string[] = [],
  ) { super(message); }
}

/**
 * The organization's REST base: `https://dev.azure.com/acme` (anything after the
 * organization is dropped), or the origin of an old `https://acme.visualstudio.com` URL.
 */
export function orgBase(org: string): string {
  let u: URL;
  try { u = new URL(org.trim()); } catch { throw new AzureDevOpsError(0, `"${org}" isn't an organization URL. It looks like https://dev.azure.com/yourorg.`, ['org']); }
  if (u.hostname === 'dev.azure.com') {
    const name = u.pathname.split('/').filter(Boolean)[0];
    if (!name) throw new AzureDevOpsError(0, 'Add your organization to the URL, for example https://dev.azure.com/yourorg.', ['org']);
    return `https://dev.azure.com/${name}`;
  }
  return u.origin;
}

export function tokenUrl(org: string): string {
  try { return `${orgBase(org)}/_usersSettings/tokens`; } catch { return 'https://dev.azure.com'; }
}

function basic(token: string): string {
  const bytes = new TextEncoder().encode(`:${token}`);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return `Basic ${btoa(bin)}`;
}

/** Azure DevOps tags can't contain ";" (the separator) or ",". */
export function tagsFor(config: Pick<AzureDevOpsConfig, 'tags'>, env?: string): string[] {
  return [...new Set(issueLabels(config.tags, env).map((t) => t.replace(/[;,]/g, ' ').trim()).filter(Boolean))];
}

/** The work item's rich text: comment, details, then the annotation JSON under "Agent context". */
export function descriptionFor(batch: Annotation[]): string {
  const build = (dropStyles: boolean, includeJson: boolean): string => {
    const parts: string[] = [];
    if (batch.length === 1) {
      const a = batch[0]!;
      parts.push(paragraph(noteLead(a)), markdownToHtml(issueDetails(a)));
    } else {
      batch.forEach((a, i) => {
        parts.push(heading(batchHeading(a, i)), paragraph(noteLead(a)), markdownToHtml(issueDetails(a, i + 1).split('\n').slice(1).join('\n')));
      });
    }
    parts.push(heading(AGENT_CONTEXT_TITLE), includeJson ? codeBlock(JSON.stringify(batchJson(batch, dropStyles), null, 2)) : paragraph(JSON_TOO_LARGE));
    return parts.join('');
  };
  for (const [dropStyles, includeJson] of [[false, true], [true, true], [true, false]] as const) {
    const d = build(dropStyles, includeJson);
    if (d.length <= DESCRIPTION_MAX) return d;
  }
  return build(true, false);
}

/** The notes in a work item's "Agent context" block. */
export function notesFromDescription(html: string): Annotation[] {
  return preBlocks(html).flatMap(notesFromJson);
}

/** A flow's rich text: the user's text, the steps, the problems, then what was recorded. */
export function flowDescription(f: FlowIssue): string {
  const { text, steps, problems, facts } = flowSections(f);
  return [
    text ? markdownToHtml(truncate(text, DESCRIPTION_MAX / 4)) : '',
    steps.length ? heading('Steps') + list(steps, true) : '',
    problems ? heading(problems.heading) + list(problems.lines) + (problems.more ? paragraph(problems.more) : '') : '',
    heading('Recorded flow'), list(facts),
  ].join('');
}

/** A value typed in the settings form: JSON when it looks like JSON, otherwise the text. */
export function fieldValue(raw: string): unknown {
  const v = raw.trim();
  if (v.startsWith('{') || v.startsWith('[')) {
    try { return JSON.parse(v); } catch { /* use as text */ }
  }
  return v;
}

type PatchOp = { op: 'add' | 'test'; path: string; value: unknown } | { op: 'remove'; path: string };
/** A person in a work item's identity fields, e.g. System.AssignedTo. */
interface Identity { id?: string; displayName?: string; uniqueName?: string }
/** Work item state categories that mean nobody needs to work on it any more. */
/** Closed for good. Resolved is not: it's where a deployed fix waits for its reporter to check it. */
const CLOSED = new Set(['Completed', 'Removed']);
/** State names that read as "deployed, waiting to be checked", for a type with no Resolved state. */
const REVIEW_NAME = /review|\bqa\b|test|verif/i;
/** A file name for a screenshot taken now, e.g. not-fixed-2026-12-01-1630.webp. */
function stampedName(prefix: string, ext: string): string {
  const d = new Date();
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${prefix}-${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}.${ext}`;
}

const PAST: Record<string, string> = { start: 'started', review: 'moved to review', resolve: 'resolved', reopen: 'sent back' };
/** The most work items the team's pins read at once. */
const TEAM_MAX = 200;
interface WitField { referenceName: string; name: string; alwaysRequired?: boolean; defaultValue?: unknown }
interface ClassificationNode { name: string; hasChildren?: boolean; children?: ClassificationNode[] }

export function azureDevOps(options: AzureDevOpsHandlerOptions = {}): Handler & {
  /** Uploads a filed note's screenshot and JSON again, for a work item whose upload failed. */
  retryAttachments(a: Annotation, config: Record<string, unknown>): Promise<AnnotationResult>;
  /** Files a recorded flow as one work item with the video attached. Throws AzureDevOpsError when it can't be created. */
  fileFlow(f: FlowIssue, config: Record<string, unknown>): Promise<FlowFiled>;
  /**
   * The project's open work items filed from `origin` (a site's origin), as read-only notes: the
   * unassigned ones, and the ones the user is assigned to or created.
   */
  teamNotes(config: Record<string, unknown>, origin: string): Promise<TeamNote[]>;
  /**
   * Takes a teammate's work item: checks it now, assigns it to the user if it is still open and
   * nobody has it, then moves it to the type's first In Progress state. The assignment only
   * applies if the item is unchanged since that check, so two people can't both get it.
   */
  pick(config: Record<string, unknown>, id: number): Promise<TeamActionResult>;
  /** Gives back a work item the user picked: unassigns it and moves it back to its first state. */
  release(config: Record<string, unknown>, id: number): Promise<TeamActionResult>;
  /** The assignee starts on it (sent to a coding agent): a new item moves to In Progress. */
  start(config: Record<string, unknown>, id: number): Promise<TeamActionResult>;
  /** The assignee deployed the fix: moves it to the review state, for the reporter to check. */
  review(config: Record<string, unknown>, id: number): Promise<TeamActionResult>;
  /** The reporter checked the fix: closes it, from any open state. */
  resolve(config: Record<string, unknown>, id: number): Promise<TeamActionResult>;
  /** The reporter found it not fixed: comments the reason and moves it back to In Progress, same assignee. */
  /** `screenshot` (a data: URL) is attached to the item and shown in the comment. */
  reopen(config: Record<string, unknown>, id: number, reason: string, screenshot?: string): Promise<TeamActionResult>;
  /** The states the item's type has, other than the one it's in. */
  statuses(config: Record<string, unknown>, id: number): Promise<TeamStatusList>;
  /** Moves the item to one of its type's states, by name. Anyone Azure DevOps lets can do it. */
  setStatus(config: Record<string, unknown>, id: number, state: string): Promise<TeamActionResult>;
} {
  const doFetch = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const retryDelay = options.retryDelayMs ?? 1000;
  /** The work item type's fields, per org, project and type: they rarely change while the worker runs. */
  const fieldCache = new Map<string, Promise<WitField[]>>();

  function settings(given: Record<string, unknown> | undefined): AzureDevOpsConfig {
    const v = validateConfig(AZURE_DEVOPS_CONFIG_SCHEMA, { ...options.config, ...given });
    if (!v.ok) throw new AzureDevOpsError(0, `Azure DevOps settings are incomplete: ${Object.values(v.errors).join(' ')}`, Object.keys(v.errors));
    return v.value as unknown as AzureDevOpsConfig;
  }

  const project = (c: Pick<AzureDevOpsConfig, 'org' | 'project'>) => `${orgBase(c.org)}/${encodeURIComponent(c.project)}`;
  const editUrl = (c: Pick<AzureDevOpsConfig, 'org' | 'project'>, id: number) => `${project(c)}/_workitems/edit/${id}`;

  async function call<T>(
    c: Pick<AzureDevOpsConfig, 'org' | 'token'>, method: string, url: string,
    body?: unknown, contentType = 'application/json',
  ): Promise<{ data: T; headers: Headers }> {
    const raw = body instanceof Blob || body instanceof Uint8Array;
    let res: Response;
    try {
      res = await doFetch(url, {
        method,
        // Never mix in the user's signed-in Azure DevOps session.
        credentials: 'omit',
        headers: {
          authorization: basic(c.token),
          accept: 'application/json',
          // A 401 instead of a redirect to the sign-in page when the token is rejected.
          'x-tfs-fedauthredirect': 'Suppress',
          ...(body !== undefined ? { 'content-type': raw ? 'application/octet-stream' : contentType } : {}),
        },
        ...(body !== undefined ? { body: raw ? (body as BodyInit) : JSON.stringify(body) } : {}),
      });
    } catch (err) {
      throw new AzureDevOpsError(0, `Couldn't reach Azure DevOps (${err instanceof Error ? err.message : String(err)}). Check the organization URL and your connection, and allow access when Chrome asks.`);
    }
    const text = await res.text();
    let data: unknown;
    try { data = text ? JSON.parse(text) : undefined; } catch { data = undefined; }
    // A rejected token can still get the sign-in page, as a 203 with HTML.
    if (res.status === 401 || (res.status === 203 && data === undefined)) {
      throw new AzureDevOpsError(401, `Azure DevOps rejected the personal access token. It may have expired, or belong to another organization. Create a new one at ${tokenUrl(c.org)} and update it in settings.`, ['token']);
    }
    if (res.ok) return { data: data as T, headers: res.headers };
    const message = (data as { message?: string } | undefined)?.message ?? '';
    if (res.status === 403) {
      throw new AzureDevOpsError(403, `Azure DevOps refused the request (403)${message ? `: ${message}` : ''}. Check that your account can create work items in this project and that the token has the Work Items (Read & write) scope.`);
    }
    if (res.status === 404 && /project/i.test(message)) {
      throw new AzureDevOpsError(404, `Azure DevOps couldn't find the project: ${message}`, ['project']);
    }
    // Rule errors name a field: an unknown person, or a required field left empty.
    const fields = /Assigned To|identity/i.test(message) ? ['assignee'] : /TF401320|Rule Error|field/i.test(message) && res.status === 400 ? ['fieldValues'] : [];
    throw new AzureDevOpsError(res.status, `Azure DevOps returned ${res.status}${message ? `: ${message}` : ''}`, fields);
  }

  async function get<T>(c: Pick<AzureDevOpsConfig, 'org' | 'token'>, url: string): Promise<T> {
    return (await call<T>(c, 'GET', url)).data;
  }

  function typeFields(c: AzureDevOpsConfig): Promise<WitField[]> {
    const key = `${orgBase(c.org)}|${c.project}|${c.workItemType}`;
    let hit = fieldCache.get(key);
    if (!hit) {
      hit = get<{ value: WitField[] }>(c, `${project(c)}/_apis/wit/workitemtypes/${encodeURIComponent(c.workItemType)}/fields?$expand=all&${API}`).then((r) => r.value ?? []);
      hit.catch(() => fieldCache.delete(key));
      fieldCache.set(key, hit);
    }
    return hit;
  }

  /** Bugs show Repro Steps on their form, not Description: write where the form shows it. */
  async function bodyField(c: AzureDevOpsConfig): Promise<string> {
    const fields = await typeFields(c).catch(() => [] as WitField[]);
    return fields.some((f) => f.referenceName === REPRO_STEPS) ? REPRO_STEPS : 'System.Description';
  }

  function requiredValues(c: AzureDevOpsConfig): PatchOp[] {
    const extra = c.fieldValues ? (JSON.parse(c.fieldValues) as Record<string, string>) : {};
    return Object.entries(extra)
      .filter(([, raw]) => raw !== '' && raw !== undefined)
      .map(([ref, raw]) => ({ op: 'add', path: `/fields/${ref}`, value: fieldValue(String(raw)) }));
  }

  async function create(c: AzureDevOpsConfig, fields: Record<string, unknown>): Promise<number> {
    const ops: PatchOp[] = [
      ...Object.entries(fields).filter(([, v]) => v !== undefined).map(([k, v]) => ({ op: 'add' as const, path: `/fields/${k}`, value: v })),
      ...requiredValues(c),
    ];
    const { data } = await call<{ id: number }>(c, 'POST', `${project(c)}/_apis/wit/workitems/$${encodeURIComponent(c.workItemType)}?${API}`, ops, 'application/json-patch+json');
    return data.id;
  }

  async function itemFields(c: AzureDevOpsConfig, batch: Annotation[]): Promise<Record<string, unknown>> {
    const first = batch[0]!;
    // The note's own choice wins over the default; for a batch, the first note's choice.
    const chosen = first.extensions?.[ASSIGNEE_KEY] as AzureDevOpsAssignee | undefined;
    const assignee = chosen ? chosen.uniqueName : c.assignee;
    return {
      'System.Title': batch.length === 1 ? issueTitle(first) : batchTitle(batch),
      [await bodyField(c)]: descriptionFor(batch),
      'System.Tags': [...new Set(batch.flatMap((a) => tagsFor(c, a.build?.env)))].join('; '),
      ...(c.areaPath ? { 'System.AreaPath': c.areaPath } : {}),
      ...(assignee ? { 'System.AssignedTo': assignee } : {}),
      // The severity the tester confirmed, as the team maps it (e.g. "1 - Critical"). Bugs have this field.
      ...(first.report?.trackers?.['azure-devops'] ? { [SEVERITY_FIELD]: first.report.trackers['azure-devops'] } : {}),
    };
  }

  /** Creates the work item; when the type has no Severity field or rejects the value, creates it without. */
  async function createWithSeverity(c: AzureDevOpsConfig, fields: Record<string, unknown>): Promise<number> {
    if (!(SEVERITY_FIELD in fields)) return create(c, fields);
    try {
      return await create(c, fields);
    } catch (err) {
      if (!(err instanceof AzureDevOpsError) || err.status !== 400) throw err;
      const { [SEVERITY_FIELD]: _s, ...rest } = fields;
      return create(c, rest);
    }
  }

  /** Uploads the files and links them to the work item, in one update. */
  async function attachFiles(c: AzureDevOpsConfig, id: number, files: Array<{ name: string; blob: Blob }>): Promise<void> {
    const ops: PatchOp[] = [];
    for (const f of files) {
      if (f.blob.size > UPLOAD_MAX) throw new AzureDevOpsError(413, `${f.name} (${megabytes(f.blob.size)}) is over the ${megabytes(UPLOAD_MAX)} the extension uploads.`);
      const { data } = await call<{ url: string }>(c, 'POST', `${project(c)}/_apis/wit/attachments?fileName=${encodeURIComponent(f.name)}&${API}`, f.blob);
      ops.push({ op: 'add', path: '/relations/-', value: { rel: 'AttachedFile', url: data.url, attributes: { comment: '' } } });
    }
    await call(c, 'PATCH', `${orgBase(c.org)}/_apis/wit/workitems/${id}?${API}`, ops, 'application/json-patch+json');
  }

  /** Retried, so a flaky upload never leads to a second work item. */
  async function attachWithRetry(c: AzureDevOpsConfig, id: number, files: Array<{ name: string; blob: Blob }>): Promise<boolean> {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await attachFiles(c, id, files);
        return true;
      } catch (err) {
        if (err instanceof AzureDevOpsError && [401, 403, 413].includes(err.status)) return false;
        if (attempt < 2) await new Promise((r) => setTimeout(r, retryDelay * (attempt + 1)));
      }
    }
    return false;
  }

  async function fileFlow(f: FlowIssue, raw: Record<string, unknown>): Promise<FlowFiled> {
    const c = settings(raw);
    const id = await create(c, {
      'System.Title': flowTitle(f),
      [await bodyField(c)]: flowDescription(f),
      'System.Tags': tagsFor(c, f.env).join('; '),
      ...(c.areaPath ? { 'System.AreaPath': c.areaPath } : {}),
      ...(c.assignee ? { 'System.AssignedTo': c.assignee } : {}),
    });
    const key = `#${id}`;
    const url = editUrl(c, id);
    const extras = flowFiles(f);
    if (!f.video) {
      const ok = await attachWithRetry(c, id, extras);
      return { key, url, attached: ok, message: ok ? `Filed work item ${key} with the replay.` : `Filed work item ${key}, but the replay couldn't be attached.` };
    }
    if (f.video.size > UPLOAD_MAX) {
      await attachWithRetry(c, id, extras);
      return { key, url, attached: false, message: `Filed work item ${key}, but the video (${megabytes(f.video.size)}) is over the ${megabytes(UPLOAD_MAX)} the extension uploads. Download it from the recording and attach a shorter one.` };
    }
    const attached = await attachWithRetry(c, id, [{ name: f.fileName ?? 'flow.mp4', blob: f.video }]);
    const extrasOk = await attachWithRetry(c, id, extras);
    if (!attached) return { key, url, attached: false, message: `Filed work item ${key}, but the video couldn't be attached. Download it from the recording and attach it by hand.` };
    return { key, url, attached: true, message: `Filed work item ${key} with the video${extrasOk ? '' : ', but the step screenshots couldn\'t be attached'}.` };
  }

  function existing(a: Annotation): AzureDevOpsLink | undefined {
    const l = a.extensions?.[LINK_KEY] as AzureDevOpsLink | undefined;
    return l && typeof l.id === 'number' ? l : undefined;
  }

  function failure(err: unknown, total: number, done = 0): HandlerResult {
    const e = err instanceof AzureDevOpsError ? err : new AzureDevOpsError(0, err instanceof Error ? err.message : String(err));
    const settingsProblem = e.fields.length > 0 || e.status === 401 || e.status === 403;
    const prefix = done > 0 ? `Created ${done} of ${total} work items, then: ` : '';
    return { ok: false, message: prefix + e.message, ...(settingsProblem ? { fix: 'settings' as const } : {}), ...(e.fields.length ? { fields: e.fields } : {}) };
  }

  // ---- The team's work items: list, pick, release ----

  /** Who the token belongs to, per organization and token. */
  const selves = new Map<string, Promise<Required<Identity>>>();
  function myself(c: AzureDevOpsConfig): Promise<Required<Identity>> {
    const k = `${orgBase(c.org)}|${c.token}`;
    let hit = selves.get(k);
    if (!hit) {
      hit = get<{ authenticatedUser?: { id?: string; providerDisplayName?: string; properties?: { Account?: { $value?: string } } } }>(c, `${orgBase(c.org)}/_apis/connectionData`)
        .then(({ authenticatedUser: u }) => ({ id: u?.id ?? '', displayName: u?.providerDisplayName ?? 'you', uniqueName: u?.properties?.Account?.$value ?? '' }));
      hit.catch(() => selves.delete(k));
      selves.set(k, hit);
    }
    return hit;
  }
  const same = (a: Identity | undefined | null, b: Identity) =>
    !!a && ((!!a.id && a.id === b.id) || (!!a.uniqueName && !!b.uniqueName && a.uniqueName.toLowerCase() === b.uniqueName.toLowerCase()));
  const person = (i: Identity): TeamPerson => ({ id: i.id ?? i.uniqueName ?? '', name: i.displayName ?? i.uniqueName ?? 'Someone' });

  /** Each work item type's states and their categories (Proposed, InProgress, Resolved, Completed, Removed). */
  const stateCache = new Map<string, Promise<Array<{ name: string; category: string }>>>();
  function states(c: AzureDevOpsConfig, type: string): Promise<Array<{ name: string; category: string }>> {
    const k = `${orgBase(c.org)}|${c.project}|${type}`;
    let hit = stateCache.get(k);
    if (!hit) {
      hit = get<{ value?: Array<{ name: string; category: string }> }>(c, `${project(c)}/_apis/wit/workitemtypes/${encodeURIComponent(type)}/states?${API}`).then((r) => r.value ?? []);
      hit.catch(() => stateCache.delete(k));
      stateCache.set(k, hit);
    }
    return hit;
  }
  async function categoryOf(c: AzureDevOpsConfig, type: string, state: string): Promise<string | undefined> {
    return (await states(c, type).catch(() => [])).find((s) => s.name === state)?.category;
  }

  /** The state a deployed fix waits in: the one set in settings, else the Resolved one, else an In Progress one named like review. */
  async function reviewStateOf(c: AzureDevOpsConfig, type: string): Promise<string | undefined> {
    const all = await states(c, type).catch(() => []);
    if (c.reviewState) return all.find((s) => s.name.toLowerCase() === c.reviewState!.trim().toLowerCase())?.name;
    return all.find((s) => s.category === 'Resolved')?.name ?? all.find((s) => s.category === 'InProgress' && REVIEW_NAME.test(s.name))?.name;
  }

  /** Where the item is in the flow, from its state. */
  async function stageOf(c: AzureDevOpsConfig, type: string, state: string): Promise<TeamStage | undefined> {
    if (state && state === await reviewStateOf(c, type)) return 'review';
    const category = await categoryOf(c, type, state);
    return category === 'Proposed' ? 'todo' : category === 'InProgress' ? 'progress' : category === 'Resolved' ? 'review'
      : category === 'Completed' || category === 'Removed' ? 'done' : undefined;
  }

  /** The notes in a work item's annotation.json attachment, for one whose description doesn't have them. */
  async function itemNotes(c: AzureDevOpsConfig, id: number): Promise<Annotation[]> {
    const { relations = [] } = await get<{ relations?: Array<{ rel: string; url: string; attributes?: { name?: string } }> }>(c, `${orgBase(c.org)}/_apis/wit/workitems/${id}?$expand=relations&${API}`);
    const file = relations.find((r) => r.rel === 'AttachedFile' && r.attributes?.name === 'annotation.json');
    if (!file) return [];
    const { data } = await call<unknown>(c, 'GET', file.url);
    return notesFromJson(JSON.stringify(data));
  }

  async function teamNotes(raw: Record<string, unknown>, origin: string): Promise<TeamNote[]> {
    const c = settings(raw);
    const tag = (tagsFor(c)[0] ?? 'agentic-ui').replace(/'/g, "''");
    // Open (checked by state category below), and free to pick, or the user's own: once picked,
    // a work item is only for its assignee and its creator.
    const query = `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.Tags] CONTAINS '${tag}'`
      + ` AND ([System.AssignedTo] = '' OR [System.AssignedTo] = @Me OR [System.CreatedBy] = @Me) ORDER BY [System.CreatedDate] DESC`;
    const { data: found } = await call<{ workItems?: Array<{ id: number }> }>(c, 'POST', `${project(c)}/_apis/wit/wiql?$top=${TEAM_MAX}&${API}`, { query });
    const ids = (found.workItems ?? []).map((w) => w.id).slice(0, TEAM_MAX);
    if (!ids.length) return [];
    const fields = ['System.Id', 'System.State', 'System.WorkItemType', 'System.AssignedTo', 'System.CreatedBy', 'System.Description', REPRO_STEPS];
    const { data } = await call<{ value?: Array<{ id: number; fields: Record<string, unknown> }> }>(c, 'POST', `${orgBase(c.org)}/_apis/wit/workitemsbatch?${API}`, { ids, fields, errorPolicy: 'omit' });
    const user = await myself(c).catch(() => null);
    const out: TeamNote[] = [];
    let fallbacks = 0;
    for (const w of data.value ?? []) {
      if (!w) continue;
      const f = w.fields;
      const state = String(f['System.State'] ?? '');
      const type = String(f['System.WorkItemType'] ?? c.workItemType);
      const category = await categoryOf(c, type, state);
      if (category && CLOSED.has(category)) continue;
      const stage = await stageOf(c, type, state);
      const html = String(f[REPRO_STEPS] ?? '') + String(f['System.Description'] ?? '');
      // Reading attachments costs a request each: only for a few items whose description lost the JSON.
      let notes = notesFromDescription(html);
      if (!notes.length && fallbacks++ < 20) notes = await itemNotes(c, w.id).catch(() => []);
      const assignee = (f['System.AssignedTo'] as Identity | undefined) ?? null;
      const reporter = f['System.CreatedBy'] as Identity | undefined;
      const lines = [`Assignee: ${assignee?.displayName ?? 'Unassigned'}`, ...(reporter?.displayName ? [`Reported by ${reporter.displayName}`] : [])];
      for (const a of notes) {
        let from = '';
        try { from = new URL(a.page.url).origin; } catch { continue; }
        if (from !== origin) continue;
        out.push({
          annotation: a, key: `#${w.id}`, url: editUrl(c, w.id), status: state || 'New', done: false, lines,
          source: 'azure-devops',
          ...(stage ? { stage } : {}),
          assignee: assignee ? person(assignee) : null,
          ...(reporter ? { reporter: person(reporter) } : {}),
          ...(user ? { yours: { assignee: same(assignee, user), reporter: same(reporter, user) } } : {}),
        });
      }
    }
    return out;
  }

  interface ItemNow { id: number; rev: number; fields: Record<string, unknown> }
  const itemNow = (c: AzureDevOpsConfig, id: number) =>
    get<ItemNow>(c, `${orgBase(c.org)}/_apis/wit/workitems/${id}?fields=System.State,System.WorkItemType,System.AssignedTo,System.CreatedBy&${API}`);
  const patch = (c: AzureDevOpsConfig, id: number, ops: PatchOp[]) =>
    call(c, 'PATCH', `${orgBase(c.org)}/_apis/wit/workitems/${id}?${API}`, ops, 'application/json-patch+json');
  /** The patch's `test /rev` failed: someone changed the item after we read it. */
  const changedMeanwhile = (err: unknown) =>
    err instanceof AzureDevOpsError && (err.status === 409 || err.status === 412 || /TF26071|TF401289|test operation|changed by (someone|another)/i.test(err.message));

  /**
   * Moves the item to its type's first state in the stage (In Progress never the review state).
   * `extra` goes in the same patch, e.g. a comment. Returns the state, or null when there's none.
   */
  async function moveTo(c: AzureDevOpsConfig, id: number, type: string, stage: TeamStage, extra: PatchOp[] = []): Promise<string | null> {
    const all = await states(c, type);
    const review = await reviewStateOf(c, type);
    const to = stage === 'review' ? review
      : all.find((s) => s.name !== review && s.category === ({ todo: 'Proposed', progress: 'InProgress', done: 'Completed' } as const)[stage])?.name;
    if (!to) return null;
    await patch(c, id, [{ op: 'add', path: '/fields/System.State', value: to }, ...extra]);
    return to;
  }

  function actionFailure(err: unknown, what: string): TeamActionResult {
    const e = err instanceof AzureDevOpsError ? err : new AzureDevOpsError(0, err instanceof Error ? err.message : String(err));
    if (e.status === 404) return { ok: false, message: `${what}: the work item is gone, or you can't see it.` };
    return { ok: false, message: `${what}: ${e.message}` };
  }

  async function pick(raw: Record<string, unknown>, id: number): Promise<TeamActionResult> {
    let c: AzureDevOpsConfig;
    try { c = settings(raw); } catch (err) { return { ok: false, message: (err as Error).message }; }
    const key = `#${id}`;
    try {
      const user = await myself(c);
      const now = await itemNow(c, id);
      const type = String(now.fields['System.WorkItemType'] ?? c.workItemType);
      const state = String(now.fields['System.State'] ?? '');
      const category = await categoryOf(c, type, state);
      if (category && (CLOSED.has(category) || category === 'Resolved')) return { ok: false, message: `${key} is already ${state}.` };
      const holder = now.fields['System.AssignedTo'] as Identity | undefined;
      if (holder && !same(holder, user)) return { ok: false, message: `${holder.displayName ?? 'Someone'} already picked ${key}.` };
      if (!holder) {
        if (!user.uniqueName) return { ok: false, message: `Couldn't pick ${key}: Azure DevOps didn't say who the token belongs to.` };
        try {
          // Only if nobody changed it since the check above: of two picks at once, one fails here.
          await patch(c, id, [{ op: 'test', path: '/rev', value: now.rev }, { op: 'add', path: '/fields/System.AssignedTo', value: user.uniqueName }]);
        } catch (err) {
          if (!changedMeanwhile(err)) throw err;
          const after = (await itemNow(c, id).catch(() => null))?.fields['System.AssignedTo'] as Identity | undefined;
          return { ok: false, message: after && !same(after, user) ? `${after.displayName ?? 'Someone'} picked ${key} just before you.` : `${key} changed while you picked it. Try again.` };
        }
      }
      return { ok: true, message: `You picked ${key}.` };
    } catch (err) {
      return actionFailure(err, `Couldn't pick ${key}`);
    }
  }

  async function release(raw: Record<string, unknown>, id: number): Promise<TeamActionResult> {
    let c: AzureDevOpsConfig;
    try { c = settings(raw); } catch (err) { return { ok: false, message: (err as Error).message }; }
    const key = `#${id}`;
    try {
      const user = await myself(c);
      const now = await itemNow(c, id);
      const holder = now.fields['System.AssignedTo'] as Identity | undefined;
      if (!same(holder, user)) return { ok: false, message: holder ? `${key} is ${holder.displayName ?? 'someone else'}'s now, not yours.` : `${key} isn't assigned to anyone.` };
      try {
        await patch(c, id, [{ op: 'test', path: '/rev', value: now.rev }, { op: 'add', path: '/fields/System.AssignedTo', value: '' }]);
      } catch (err) {
        if (changedMeanwhile(err)) return { ok: false, message: `${key} changed while you released it. Try again.` };
        throw err;
      }
      const type = String(now.fields['System.WorkItemType'] ?? c.workItemType);
      const stage = await stageOf(c, type, String(now.fields['System.State'] ?? ''));
      const to = stage === 'progress' ? await moveTo(c, id, type, 'todo').catch(() => null) : null;
      return { ok: true, message: `You released ${key}${to ? ` and moved it back to ${to}` : ''}. Anyone on the team can pick it now.` };
    } catch (err) {
      return actionFailure(err, `Couldn't release ${key}`);
    }
  }

  /**
   * Moves a work item on in the flow, after checking it now: only its assignee (`by`) or its
   * creator may, and only from the stages in `from`. `extra` goes in the same patch.
   */
  async function step(
    raw: Record<string, unknown>, id: number, opts: {
      by: 'assignee' | 'reporter'; from: TeamStage[]; to: TeamStage; what: string;
      done: (to: string) => string;
      /** More of the same update, e.g. a comment; a function runs only once the checks pass. */
      extra?: PatchOp[] | ((c: AzureDevOpsConfig) => Promise<PatchOp[]>);
    },
  ): Promise<TeamActionResult> {
    let c: AzureDevOpsConfig;
    try { c = settings(raw); } catch (err) { return { ok: false, message: (err as Error).message }; }
    const key = `#${id}`;
    try {
      const user = await myself(c);
      const now = await itemNow(c, id);
      const holder = now.fields['System.AssignedTo'] as Identity | undefined;
      const creator = now.fields['System.CreatedBy'] as Identity | undefined;
      if (!same(opts.by === 'assignee' ? holder : creator, user)) {
        return { ok: false, message: opts.by === 'assignee'
          ? `${key} isn't assigned to you${holder ? `: ${holder.displayName ?? 'someone else'} has it` : ''}.`
          : `Only ${creator?.displayName ?? 'the person who filed it'} can ${opts.what} ${key}.` };
      }
      const type = String(now.fields['System.WorkItemType'] ?? c.workItemType);
      const state = String(now.fields['System.State'] ?? '');
      const stage = await stageOf(c, type, state);
      // Already there: nothing to do, except for a reopen, whose reason would be lost.
      if (stage === opts.to && !opts.extra) return { ok: true, message: `${key} is already ${state}.` };
      if (stage && !opts.from.includes(stage)) return { ok: false, message: `${key} is ${state}, so it can't be ${PAST[opts.what] ?? opts.what} now.` };
      const extra = typeof opts.extra === 'function' ? await opts.extra(c) : opts.extra;
      const to = await moveTo(c, id, type, opts.to, extra);
      if (!to) {
        return { ok: false, message: opts.to === 'review'
          ? `${type} has no ${c.reviewState ? `state ${c.reviewState}` : 'review state (Resolved, or one such as "In Review")'}. Choose the review state in the site's Azure DevOps settings.`
          : `${type} has no ${opts.to === 'done' ? 'closed' : 'In Progress'} state.` };
      }
      return { ok: true, message: opts.done(to) };
    } catch (err) {
      return actionFailure(err, `Couldn't ${opts.what} ${key}`);
    }
  }

  const start = (raw: Record<string, unknown>, id: number) => step(raw, id, {
    by: 'assignee', from: ['todo'], to: 'progress', what: 'start', done: (to) => `#${id} is ${to} now.`,
  });
  const review = (raw: Record<string, unknown>, id: number) => step(raw, id, {
    by: 'assignee', from: ['todo', 'progress'], to: 'review', what: 'review', done: (to) => `#${id} is ${to} now: its reporter can check the fix.`,
  });
  const resolve = (raw: Record<string, unknown>, id: number) => step(raw, id, {
    by: 'reporter', from: ['todo', 'progress', 'review'], to: 'done', what: 'resolve', done: (to) => `#${id} is ${to}.`,
  });
  // The reason goes in History, which Azure DevOps shows as a discussion comment.
  // A screenshot of the page now is uploaded first, best effort, linked to the item and shown in the comment.
  const reopen = (raw: Record<string, unknown>, id: number, reason: string, screenshot?: string) => {
    let attached = false;
    let failed = false;
    return step(raw, id, {
      by: 'reporter', from: ['review'], to: 'progress', what: 'reopen',
      done: (to) => `#${id} is back in ${to}, with your reason${attached ? ' and a screenshot' : ''} as a comment.${failed ? ' The screenshot couldn\'t be attached.' : ''}`,
      extra: async (c) => {
        const ops: PatchOp[] = [];
        let img = '';
        const shot = screenshot ? decodeDataUrl(screenshot) : null;
        if (shot) {
          try {
            const blob = new Blob([shot.bytes as BlobPart], { type: shot.type });
            if (blob.size > UPLOAD_MAX) throw new Error('too large');
            const { data } = await call<{ url: string }>(c, 'POST', `${project(c)}/_apis/wit/attachments?fileName=${encodeURIComponent(stampedName('not-fixed', shot.ext))}&${API}`, blob);
            ops.push({ op: 'add', path: '/relations/-', value: { rel: 'AttachedFile', url: data.url, attributes: { comment: 'Not fixed' } } });
            img = `<p><img src="${escapeHtml(data.url)}" alt="Screenshot of the page now"></p>`;
            attached = true;
          } catch {
            failed = true;
          }
        }
        return [{ op: 'add', path: '/fields/System.History', value: `<p><b>Not fixed:</b> ${escapeHtml(reason.trim() || 'no reason given.')}</p>${img}` }, ...ops];
      },
    });
  };

  async function statuses(raw: Record<string, unknown>, id: number): Promise<TeamStatusList> {
    let c: AzureDevOpsConfig;
    try { c = settings(raw); } catch (err) { return { ok: false, message: (err as Error).message }; }
    try {
      const now = await itemNow(c, id);
      const type = String(now.fields['System.WorkItemType'] ?? c.workItemType);
      const current = String(now.fields['System.State'] ?? '');
      const options = [];
      for (const st of await states(c, type)) {
        if (st.name === current) continue;
        const stage = await stageOf(c, type, st.name);
        options.push({ id: st.name, name: st.name, ...(stage ? { stage } : {}) });
      }
      return { ok: true, current, options };
    } catch (err) {
      return { ok: false, message: actionFailure(err, `Couldn't read #${id}'s states`).message };
    }
  }

  async function setStatus(raw: Record<string, unknown>, id: number, state: string): Promise<TeamActionResult> {
    let c: AzureDevOpsConfig;
    try { c = settings(raw); } catch (err) { return { ok: false, message: (err as Error).message }; }
    try {
      await patch(c, id, [{ op: 'add', path: '/fields/System.State', value: state }]);
      return { ok: true, message: `#${id} is ${state} now.` };
    } catch (err) {
      const e = err instanceof AzureDevOpsError ? err : null;
      if (e?.status === 403) return { ok: false, message: `Couldn't move #${id}: Azure DevOps refused (403). It needs the "Edit work items in this node" permission.` };
      return actionFailure(err, `Couldn't move #${id} to ${state}`);
    }
  }

  /** People in the project's teams (at most 20 teams), by name. */
  async function teamMembers(c: AzureDevOpsConfig): Promise<ConfigOption[]> {
    const base = `${orgBase(c.org)}/_apis/projects/${encodeURIComponent(c.project)}/teams`;
    const teams = (await get<{ value: Array<{ id: string }> }>(c, `${base}?$top=20&${API}`)).value ?? [];
    const people = new Map<string, string>();
    for (const t of teams) {
      const members = (await get<{ value: Array<{ identity?: { displayName?: string; uniqueName?: string; isContainer?: boolean } }> }>(c, `${base}/${t.id}/members?$top=500&${API}`)).value ?? [];
      for (const m of members) {
        const i = m.identity;
        if (i?.uniqueName && !i.isContainer) people.set(i.uniqueName, i.displayName || i.uniqueName);
      }
    }
    return [...people].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
  }

  async function projects(c: AzureDevOpsConfig): Promise<ConfigOption[]> {
    const out: ConfigOption[] = [];
    let token = '';
    for (let page = 0; page < 10; page++) {
      const { data, headers } = await call<{ value: Array<{ name: string }> }>(c, 'GET', `${orgBase(c.org)}/_apis/projects?$top=500${token ? `&continuationToken=${encodeURIComponent(token)}` : ''}&${API}`);
      out.push(...(data.value ?? []).map((p) => ({ value: p.name, label: p.name })));
      token = headers.get('x-ms-continuationtoken') ?? '';
      if (!token) break;
    }
    return out.sort((a, b) => a.label.localeCompare(b.label));
  }

  async function workItemTypes(c: AzureDevOpsConfig): Promise<ConfigOption[]> {
    const types = (await get<{ value: Array<{ name: string; isDisabled?: boolean }> }>(c, `${project(c)}/_apis/wit/workitemtypes?${API}`)).value ?? [];
    // Types the project keeps out of the backlog (Test Case, Code Review Request…).
    const hidden = new Set<string>();
    const cats = await get<{ value: Array<{ referenceName: string; workItemTypes?: Array<{ name: string }> }> }>(c, `${project(c)}/_apis/wit/workitemtypecategories?${API}`).catch(() => ({ value: [] }));
    for (const cat of cats.value ?? []) if (cat.referenceName === 'Microsoft.HiddenCategory') for (const t of cat.workItemTypes ?? []) hidden.add(t.name);
    return types.filter((t) => !t.isDisabled && !hidden.has(t.name)).map((t) => ({ value: t.name, label: t.name })).sort((a, b) => a.label.localeCompare(b.label));
  }

  async function areaPaths(c: AzureDevOpsConfig): Promise<ConfigOption[]> {
    const root = await get<ClassificationNode>(c, `${project(c)}/_apis/wit/classificationnodes/areas?$depth=5&${API}`);
    const out: ConfigOption[] = [];
    const walk = (n: ClassificationNode, path: string) => {
      out.push({ value: path, label: path });
      for (const child of n.children ?? []) walk(child, `${path}\\${child.name}`);
    };
    walk(root, root.name);
    return out;
  }

  return {
    name: 'azure-devops',
    label: options.label ?? 'Send to Azure DevOps',
    schemaVersions: [1],
    twoWay: false,
    files: true,
    configSchema: AZURE_DEVOPS_CONFIG_SCHEMA,

    async configOptions(field: string, raw: Record<string, unknown>): Promise<ConfigOption[]> {
      const c = { ...options.config, ...raw } as AzureDevOpsConfig;
      if (field === 'project') return projects(c);
      if (field === 'workItemType') return workItemTypes(c);
      if (field === 'areaPath') return areaPaths(c);
      if (field === 'assignee') return teamMembers(c);
      if (field === 'reviewState') {
        return (await states(c, c.workItemType)).filter((st) => st.category === 'InProgress' || st.category === 'Resolved').map((st) => ({ value: st.name, label: st.name }));
      }
      if (field === 'fieldValues') {
        fieldCache.clear();
        return (await typeFields(c))
          .filter((f) => f.alwaysRequired && (f.defaultValue === undefined || f.defaultValue === null || f.defaultValue === '') && !HANDLED_FIELDS.has(f.referenceName))
          .map((f) => ({ value: f.referenceName, label: f.name }));
      }
      return [];
    },

    async checkConfig(raw: Record<string, unknown>): Promise<ConfigCheck> {
      const c = { ...options.config, ...raw } as AzureDevOpsConfig;
      const missing = (['org', 'token'] as const).filter((k) => !c[k]);
      if (missing.length) return { ok: false, message: `Fill in ${missing.map((m) => AZURE_DEVOPS_CONFIG_SCHEMA.properties[m]!.title).join(', ')} first.` };
      try {
        const me = await get<{ authenticatedUser?: { providerDisplayName?: string; descriptor?: string } }>(c, `${orgBase(c.org)}/_apis/connectionData`);
        const user = me.authenticatedUser;
        if (!user || /anonymous/i.test(user.descriptor ?? '')) throw new AzureDevOpsError(401, `Azure DevOps didn't accept the token for this organization. Create one at ${tokenUrl(c.org)}.`, ['token']);
        // Listing projects needs the Project and Team (Read) scope, which choosing a project does too.
        await get(c, `${orgBase(c.org)}/_apis/projects?$top=1&${API}`);
        return { ok: true, message: `Connected as ${user.providerDisplayName ?? 'you'}.` };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    },

    async send(batch: Annotation[], ctx: HandlerContext): Promise<HandlerResult> {
      let c: AzureDevOpsConfig;
      try { c = settings(ctx.config); } catch (err) { return failure(err, batch.length); }
      const results: AnnotationResult[] = [];
      const report = async (r: AnnotationResult) => { results.push(r); await ctx.onResult?.(r); };

      // Already filed (e.g. a batch interrupted after creating the work item): never create a second one.
      const fresh: Annotation[] = [];
      for (const a of batch) {
        const l = existing(a);
        if (l) await report({ id: a.id, ok: true, link: l.url, extensions: { [LINK_KEY]: l } });
        else fresh.push(a);
      }
      const groups = c.perBatch ? (fresh.length ? [fresh] : []) : fresh.map((a) => [a]);
      let created = 0;
      let attachFailures = 0;
      for (const group of groups) {
        let id: number;
        try {
          id = await createWithSeverity(c, await itemFields(c, group));
        } catch (err) {
          const f = failure(err, groups.length, created);
          for (const a of groups.slice(groups.indexOf(group)).flat()) results.push({ id: a.id, ok: false, message: f.message! });
          return { ...f, results };
        }
        created++;
        const url = editUrl(c, id);
        // Saved before the attachments, so a retry after any failure skips this work item.
        for (const a of group) await report({ id: a.id, ok: true, link: url, extensions: { [LINK_KEY]: { id, url, attachments: 'pending' } satisfies AzureDevOpsLink } });
        const attached = await attachWithRetry(c, id, noteFiles(group));
        if (!attached) attachFailures++;
        for (const a of group) {
          const r = results.find((x) => x.id === a.id)!;
          r.extensions = { [LINK_KEY]: { id, url, attachments: attached ? 'done' : 'failed' } satisfies AzureDevOpsLink };
          await ctx.onResult?.(r);
        }
      }
      const ids = [...new Set(results.map((r) => (r.extensions?.[LINK_KEY] as AzureDevOpsLink | undefined)?.id).filter((x) => x !== undefined))];
      const links = [...new Set(results.map((r) => r.link).filter((l): l is string => !!l))];
      const n = ids.length;
      return {
        ok: true,
        links,
        results,
        message: `Filed ${n} work item${n === 1 ? '' : 's'}: ${ids.map((i) => `#${i}`).join(', ')}.${attachFailures ? ` ${attachFailures} couldn't get the screenshot attached; open the note to retry.` : ''}`,
      };
    },

    fileFlow,
    teamNotes,
    pick,
    start,
    review,
    resolve,
    reopen,
    statuses,
    setStatus,

    /** Swaps the work item's screenshot for the note's current one (or just removes it), in one update. Only for a note alone on its item. */
    async reshoot(a: Annotation, ctx: HandlerContext): Promise<HandlerResult> {
      const l = existing(a);
      if (!l) return { ok: false, message: 'This note has no work item yet.' };
      let c: AzureDevOpsConfig;
      try { c = settings(ctx.config); } catch (err) { return failure(err, 1); }
      try {
        const { relations = [] } = await get<{ relations?: Array<{ rel: string; url: string; attributes?: { name?: string } }> }>(c, `${orgBase(c.org)}/_apis/wit/workitems/${l.id}?$expand=relations&${API}`);
        const ops: PatchOp[] = [];
        // Removed from the end, so the earlier indexes stay right.
        relations.forEach((r, i) => { if (r.rel === 'AttachedFile' && SCREENSHOT_FILE.test(r.attributes?.name ?? '')) ops.unshift({ op: 'remove', path: `/relations/${i}` }); });
        const shot = noteFiles([a]).filter((f) => f.name.startsWith('screenshot'));
        for (const f of shot) {
          if (f.blob.size > UPLOAD_MAX) return { ok: false, message: `The screenshot (${megabytes(f.blob.size)}) is over the ${megabytes(UPLOAD_MAX)} the extension uploads.` };
          const { data } = await call<{ url: string }>(c, 'POST', `${project(c)}/_apis/wit/attachments?fileName=${encodeURIComponent(f.name)}&${API}`, f.blob);
          ops.push({ op: 'add', path: '/relations/-', value: { rel: 'AttachedFile', url: data.url, attributes: { comment: '' } } });
        }
        if (ops.length) await patch(c, l.id, ops);
        return { ok: true, links: [l.url], message: shot.length ? `Updated the screenshot on #${l.id}.` : `Removed the screenshot from #${l.id}.` };
      } catch (err) {
        const e = err instanceof AzureDevOpsError ? err : new AzureDevOpsError(0, err instanceof Error ? err.message : String(err));
        const message = e.status === 404 ? `#${l.id} is gone from Azure DevOps, or you can no longer see it.`
          : e.status === 403 ? `Azure DevOps didn't let you edit #${l.id}: it needs the "Edit work items in this node" permission.`
            : `Couldn't change #${l.id}'s screenshot: ${e.message}`;
        return { ok: false, message };
      }
    },
    release,

    /** Moves the notes' work items to the Recycle Bin. One already gone counts as deleted; one Azure DevOps won't delete is kept, with its notes. */
    async unfile(batch: Annotation[], ctx: HandlerContext): Promise<HandlerResult> {
      let c: AzureDevOpsConfig;
      try { c = settings(ctx.config); } catch (err) { return failure(err, batch.length); }
      const results: AnnotationResult[] = [];
      const deleted: number[] = [];
      const errors: string[] = [];
      const byId = new Map<number, Annotation[]>();
      for (const a of batch) {
        const l = existing(a);
        if (!l) results.push({ id: a.id, ok: true });
        else byId.set(l.id, [...(byId.get(l.id) ?? []), a]);
      }
      for (const [id, notes] of byId) {
        let message: string | undefined;
        try {
          await call(c, 'DELETE', `${project(c)}/_apis/wit/workitems/${id}?${API}`);
          deleted.push(id);
        } catch (err) {
          const e = err instanceof AzureDevOpsError ? err : new AzureDevOpsError(0, err instanceof Error ? err.message : String(err));
          if (e.status === 404) deleted.push(id); // already deleted, or no longer visible to you
          else if (e.status === 403) message = `Azure DevOps didn't let you delete #${id}: it needs the "Delete and restore work items" permission. Ask a project admin, or delete it in Azure DevOps.`;
          else message = `Couldn't delete #${id}: ${e.message}`;
        }
        if (message) errors.push(message);
        for (const a of notes) results.push({ id: a.id, ok: !message, ...(message ? { message } : {}) });
      }
      const n = deleted.length;
      const done = n ? `Moved ${n === 1 ? `#${deleted[0]}` : `${n} work items (${deleted.map((d) => `#${d}`).join(', ')})`} to the Azure DevOps Recycle Bin.` : '';
      return { ok: errors.length === 0, results, message: [done, ...errors].filter(Boolean).join(' ') || 'Nothing to delete in Azure DevOps.' };
    },

    /** Rewrites the notes' work items (title, description, severity) from the notes as they are now. */
    async refile(batch: Annotation[], ctx: HandlerContext): Promise<HandlerResult> {
      let c: AzureDevOpsConfig;
      try { c = settings(ctx.config); } catch (err) { return failure(err, batch.length); }
      const results: AnnotationResult[] = [];
      const updated: number[] = [];
      const errors: string[] = [];
      const byId = new Map<number, Annotation[]>();
      for (const a of batch) {
        const l = existing(a);
        if (!l) results.push({ id: a.id, ok: false, message: 'This note has no work item yet.' });
        else byId.set(l.id, [...(byId.get(l.id) ?? []), a]);
      }
      const body = await bodyField(c);
      for (const [id, notes] of byId) {
        const first = notes[0]!;
        const ops: PatchOp[] = [
          { op: 'add', path: '/fields/System.Title', value: notes.length === 1 ? issueTitle(first) : batchTitle(notes) },
          { op: 'add', path: `/fields/${body}`, value: descriptionFor(notes) },
        ];
        const severity = first.report?.trackers?.['azure-devops'];
        let message: string | undefined;
        try {
          try {
            await patch(c, id, severity ? [...ops, { op: 'add', path: `/fields/${SEVERITY_FIELD}`, value: severity }] : ops);
          } catch (err) {
            // The type has no Severity field, or rejects the value: update the rest.
            if (!severity || !(err instanceof AzureDevOpsError) || err.status !== 400) throw err;
            await patch(c, id, ops);
          }
          updated.push(id);
        } catch (err) {
          const e = err instanceof AzureDevOpsError ? err : new AzureDevOpsError(0, err instanceof Error ? err.message : String(err));
          message = e.status === 404 ? `#${id} is gone from Azure DevOps, or you can no longer see it.`
            : e.status === 403 ? `Azure DevOps didn't let you edit #${id}: it needs the "Edit work items in this node" permission.`
              : `Couldn't update #${id}: ${e.message}`;
          errors.push(message);
        }
        for (const a of notes) results.push({ id: a.id, ok: !message, ...(message ? { message } : { link: existing(a)!.url }) });
      }
      const n = updated.length;
      const done = n ? `Updated ${updated.map((i) => `#${i}`).join(', ')} in Azure DevOps.` : '';
      return { ok: errors.length === 0 && results.every((r) => r.ok), results, message: [done, ...errors].filter(Boolean).join(' ') || 'Nothing to update in Azure DevOps.' };
    },

    async retryAttachments(a: Annotation, raw: Record<string, unknown>): Promise<AnnotationResult> {
      const l = existing(a);
      if (!l) return { id: a.id, ok: false, message: 'This note has no work item yet.' };
      let c: AzureDevOpsConfig;
      try { c = settings(raw); } catch (err) { return { id: a.id, ok: false, message: (err as Error).message }; }
      const ok = await attachWithRetry(c, l.id, noteFiles([a]));
      return { id: a.id, ok: true, link: l.url, extensions: { [LINK_KEY]: { ...l, attachments: ok ? 'done' : 'failed' } }, ...(ok ? {} : { message: `Couldn't attach the files to #${l.id}.` }) };
    },
  };
}
