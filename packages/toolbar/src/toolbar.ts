import {
  AdapterRegistry, applyResult, applyRules, emptyReport, missingSections, severityLabel,
  type ImproveDraft, type NoteReport, type TeamRules, areaTarget, captureElement, MAX_SCREENSHOTS, screenshotsOf, createAnnotation, DEFAULT_IGNORE_ATTRIBUTE, filedLinks, filedUnlinked,
  filedToDelete, findText, isUnsent, onPage, pageInfo, relocate, textTarget, toMarkdown,
  type Adapter, type Annotation, type AnnotationResult, type AskAnswer, type CaptureOptions, type ElementInfo, type Handler, type Rect,
  type PendingAsk, type StatusUpdate, type Target, type TeamAction, type TeamActionResult, type TeamNote, type TeamStage, type TeamStatusList, type FlowCounts, type FlowEvent, type FlowEventKind,
} from '@agentic-ui/core';
import { clear, h, place } from './dom.js';
import { icon, type IconName } from './icons.js';
import { formatShortcut, matchesShortcut, shortcutFromEvent } from './shortcut.js';
import {
  ANNOTATION_COLORS, AnnotationStore, DEFAULT_ANNOTATION_COLOR, DEFAULT_SETTINGS, localStorageBackend, readSettings, saveSettings,
  type Settings, type ToolbarPosition, type ToolbarStorage, type ToolbarTheme,
} from './store.js';
import { CSS, PAGE_CURSOR_CSS } from './styles.js';
import { startTour, type Tour, type TourStep } from './tour.js';

/** The toolbar's guided tours: the bar, a new note's card, and a saved note's card. */
export type TourId = 'toolbar' | 'note' | 'saved-note';

/** Remembers which tours the user has been through, so each starts on its own once. */
export interface TourHost {
  seen(id: TourId): boolean | Promise<boolean>;
  done(id: TourId): void;
  /** The tour to go on to from the end of this one, e.g. the extension's side panel. */
  next?(id: TourId): { label: string; run(): void } | undefined;
}

export interface InitOptions {
  adapters?: Adapter[];
  handlers?: Handler[];
  /**
   * Handlers that are always shown, with no switch under Send to in the settings, e.g. the
   * extension's Export (a site turns it off in its own settings instead). A switch turned
   * off before is ignored.
   */
  alwaysOn?: string[];
  /** Namespace for saved annotations and settings. Defaults to the page origin. */
  project?: string;
  /**
   * Origins linked to this site (staging, for localhost). The stored notes may include notes made
   * there: they show on the same paths here, with pins in their own colour.
   */
  linkedOrigins?: string[];
  /** Team-wide defaults; a developer's saved settings override them. */
  defaults?: Partial<Settings>;
  ignoreAttribute?: string;
  /** Where annotations and settings are kept. Default localStorage. */
  storage?: ToolbarStorage;
  /** Storage key for settings. Default `agentic-ui:<project>:settings`. */
  settingsKey?: string;
  /** Shadow root mode. The extension uses 'closed' so page scripts can't read or click the toolbar. */
  shadowMode?: ShadowRootMode;
  /** Sets `data-agentic-ui-toolbar` on <html>, so the extension knows to step aside. Default true. */
  marker?: boolean;
  /** Short label shown on the bar, e.g. the environment ("staging"). */
  badge?: string;
  /**
   * Adds to a new annotation before it is saved, e.g. a screenshot and build info.
   * `hideUi()` hides the toolbar and pins until the returned function is called.
   */
  enrich?(a: Annotation, ctx: EnrichContext): Promise<Annotation>;
  /**
   * Shows the notes somewhere else when the Notes button is clicked, e.g. the extension's
   * side panel. Resolve false to show the toolbar's own list instead.
   */
  openNotes?(): boolean | Promise<boolean>;
  /** Extra buttons for the settings panel, e.g. "Extension settings". */
  links?: Array<{ label: string; onClick(): void }>;
  /** Adds a close button to the bar; the host takes the toolbar down (e.g. the extension stops showing it on the tab). */
  onClose?(): void;
  /** Extra controls in a draft note's popover, e.g. a Jira assignee. */
  noteFields?: NoteField[];
  /** Called after a note is added or saved, with the values of `noteFields`. */
  afterSave?(a: Annotation, values: NoteFieldValues, toolbar: ToolbarController): void;
  /** Records the page as a video. Without it, there is no Flow button. */
  flow?: FlowHost;
  /**
   * Picks, releases or moves on a teammate's note in the tracker it was filed to (Jira, Azure
   * DevOps): start, review (deployed), resolve, and reopen with `opts.reason` and, when the
   * reporter keeps it ticked, `opts.screenshot` of the page now (a data: URL). Only notes with a
   * `stage` get the flow's actions. Resolve after the team's notes are reloaded with `setTeamNotes`.
   * Without it, their pins are read-only.
   */
  teamAction?(note: TeamNote, action: TeamAction, opts?: { reason?: string; screenshot?: string }): Promise<TeamActionResult>;
  /**
   * The statuses a ticket can move to now, and moving it there: the note menu's Change status,
   * on team notes and on the user's own notes filed as a ticket. Without both, there is none.
   * Resolve `teamSetStatus` after the team's notes are reloaded.
   */
  teamStatuses?(note: TeamNote): Promise<TeamStatusList>;
  teamSetStatus?(note: TeamNote, to: string): Promise<TeamActionResult>;
  /**
   * Ticket fields on notes (Expected, Actual, Steps, Severity) and Improve, which drafts
   * them with a model. The tester always confirms a draft. Without it, notes are just comments.
   */
  improve?: ImproveHost;
  /**
   * First-run tours: the bar when the toolbar first shows, and the note card the first time one
   * opens. Without it, none start on their own; `startTour` still shows them.
   */
  tours?: TourHost;
}

/** Ticket fields and Improve: the host keeps the team's rules and talks to the model. */
export interface ImproveHost {
  /** Asked each time a popover opens. Null: no ticket fields on this site. */
  settings(): Promise<ImproveSettings | null>;
  /**
   * Drafts the fields for a note that has its screenshot and details. `clarified` is the
   * tester's answer to the model's question; then the model asks no other.
   */
  run(a: Annotation, ctx: { flowSteps: string[]; clarified?: { question: string; answer: string } }): Promise<ImproveDraft>;
  /** Opens the settings where a model is chosen. */
  setup?(): void;
}

export interface ImproveSettings {
  rules: TeamRules;
  /**
   * The model Improve uses, and where the note goes, e.g. "Sends the note and screenshot to
   * Anthropic". Null: no model, so only the form.
   */
  model: { label: string; privacy: string } | null;
  /** No model yet, and the team hasn't turned AI off: Improve offers to connect one (`ImproveHost.setup`). */
  connect?: boolean;
}

/**
 * Records a flow: the host does the recording (the extension captures the tab), the
 * toolbar shows the button and the time. Errors thrown are shown on the toolbar.
 */
export interface FlowHost {
  /** Starts recording; `replay` also records the page's DOM (when `replay` below is offered). */
  start(opts?: { replay?: boolean }): Promise<FlowRun>;
  /** Stops recording and saves it. */
  stop(): Promise<FlowRecording>;
  /**
   * Where the recording can go with a title and description, e.g. a Jira issue or Claude Code.
   * The first is the form's main button; after sending to one, the form offers the others.
   * Without it, the form can't send.
   */
  send?: FlowSend | FlowSend[];
  /** Opens the recording to watch or download it. */
  watch?(rec: FlowRecording): void;
  /** Deletes the recording. */
  discard?(rec: FlowRecording): Promise<void>;
  /** Deletes every recording of the site that wasn't sent (offered when several are waiting). Returns how many. */
  discardAll?(): Promise<number>;
  /** The problems so far in the recording, for the counters' list. */
  events?(): Promise<FlowEvent[]>;
  /** A recording already running when the toolbar mounts, e.g. after a page load. */
  running?: FlowRun;
  /**
   * Offers "Video + replay" next to Flow: the page's DOM recorded with the video. `on` is
   * the site's default. Without it, flows are video only.
   */
  replay?: { on: boolean };
  /**
   * False where flows can't be recorded (e.g. a replay-only browser on a site with screenshots
   * off): no Flow button, but recordings made another way (a replay of the last minutes) still get their form.
   */
  record?: boolean;
  /**
   * Flows record a replay of the page and no video (Firefox, which can't capture the tab).
   * There is no Video / Video + replay choice then.
   */
  replayOnly?: boolean;
}

/** One place a recorded flow can be sent. */
export interface FlowSend {
  /** e.g. "Send to Jira". */
  label: string;
  /** Whether sending is set up for this site. */
  available(): Promise<boolean>;
  /** `recordingKept`: the video didn't go with it and can still be downloaded (Watch). */
  run(rec: FlowRecording, form: { title: string; description: string }): Promise<FlowSent>;
  /** Opens the destination's settings, for when it isn't set up. */
  setup?(): void;
}

export interface FlowSent { message: string; link?: string; key?: string; recordingKept?: boolean }

/** A recording in progress. */
export interface FlowRun { id: string; startedAt: number; counts?: FlowCounts; replay?: boolean }

/** `kept`: a replay made from the minutes the browser kept (no video). `mimeType` is empty for a recording without a video. */
export interface FlowRecording { id: string; durationMs?: number; bytes: number; counts?: FlowCounts; kept?: boolean; mimeType?: string }

/** A recording with no video, only a replay of the page. */
const noVideo = (r: FlowRecording) => !!r.kept || r.mimeType === '';

export type NoteFieldValues = Record<string, string | boolean>;

export interface NoteField {
  id: string;
  label: string;
  kind: 'select' | 'checkbox';
  /** Choices for a select. Reloaded each time a popover opens; the last list shows meanwhile. */
  options?(): Promise<Array<{ value: string; label: string }>>;
  /** Whether to show the field; checked each time a popover opens. Default true. */
  visible?(): boolean | Promise<boolean>;
  /** Show the field only when adding a note, not when editing one. */
  newOnly?: boolean;
  /** The handler the field is for (Jira's assignee): hidden while that handler is switched off. */
  handler?: string;
  /** The value to show: from the note being edited, or for a new note when `a` is null. */
  initial(a: Annotation | null): string | boolean;
  /** Writes the value onto the note. Fields that only steer `afterSave` can leave this out. */
  apply?(a: Annotation, value: string | boolean): Annotation;
}

export interface EnrichContext {
  anchor: Element | null;
  /** The annotation colour in use, as #rrggbb, for outlines drawn outside the toolbar. */
  color: string;
  /**
   * The part of the page the note is about, measured now, in viewport pixels: the
   * selected words for a text note. Null when it is the anchor element itself.
   */
  region?(): Rect | null;
  /**
   * Every element the note is about, measured now, in viewport pixels, each with its 1-based place
   * in `target.elements`: more than one for a shift-click selection. Elements no longer on the page
   * are left out. Empty when there is only `region` or the anchor.
   */
  regions?(): Array<Rect & { n: number }>;
  hideUi(): Promise<() => void>;
}

export interface ToolbarController {
  readonly annotations: readonly Annotation[];
  isAnnotating(): boolean;
  setAnnotating(on: boolean): void;
  /** Shows a short message on the toolbar. */
  notify(message: string, error?: boolean): void;
  /**
   * Sends draft notes through one handler: all drafts, or only `ids`. Sends through the
   * same handler run one after another, so a call made during a send waits its turn.
   */
  send(handler: string, ids?: string[]): Promise<void>;
  /**
   * Notes the team filed from this site (e.g. open Jira issues), shown as read-only pins
   * on the pages they were filed from. Replaces the previous list.
   */
  setTeamNotes(notes: TeamNote[]): void;
  /**
   * Opens a teammate's note by its key (e.g. SHOP-142), scrolled into view: now if it's on this
   * page, else when the next `setTeamNotes` brings it. Says so if that doesn't have it either.
   * `send`: then sends it to the site's coding agent, when the user has picked it.
   */
  openTeamNote(key: string, opts?: { send?: boolean }): void;
  /** Scrolls to one of the user's notes and opens its card (the side panel's "Show on page"). */
  openNote(id: string): void;
  /** The flow recording started, or stopped (null). */
  setFlow(run: FlowRun | null): void;
  /** How many problems the page has had since the recording started. */
  setFlowCounts(counts: FlowCounts): void;
  /** A recording ended without the toolbar's Stop (e.g. a time limit): asks for its title and description. */
  flowStopped(rec: FlowRecording, message?: string, opts?: { waiting?: number }): void;
  /** Shows a tour now, seen or not. */
  startTour(id: TourId): void;
  destroy(): void;
}

/** Bumped when the marker's meaning changes. */
export const MARKER_ATTRIBUTE = 'data-agentic-ui-toolbar';
export const MARKER_VERSION = '0.1';

interface FlowForm {
  rec: FlowRecording;
  /** Other recordings from earlier, not sent either, after this one. */
  waiting?: number;
  title: string;
  description: string;
  /** The destination being sent to, by index in the host's sends. */
  busy: number | null;
  /** Per destination, whether the host can send it now; undefined while checking. */
  canSend: Array<boolean | undefined>;
  /** Why the recording ended, when it wasn't the Stop button. */
  info?: string;
  error?: string;
  /** What each destination it went to said, by index. Once there is one, the form shows the result. */
  filed: Array<FlowSent | undefined>;
}

const STAGE_ORDER: Record<TeamStage, number> = { todo: 0, progress: 1, review: 2, done: 3 };
/** Statuses in the flow's order: to do, in progress, review, done; others last, as the tracker gave them. */
function byStage<T extends { stage?: TeamStage }>(list: T[]): T[] {
  return list.map((x, i) => ({ x, i })).sort((a, b) => (STAGE_ORDER[a.x.stage!] ?? 4) - (STAGE_ORDER[b.x.stage!] ?? 4) || a.i - b.i).map(({ x }) => x);
}

/** The note card's ⋯ menu: its main list, or a ticket's statuses. */
interface NoteMenu {
  view: 'main' | 'status';
  /** The ticket's statuses, once loaded. */
  list?: TeamStatusList;
  /** Working on something from the menu: its item, e.g. "update-screenshot" or a status ID. */
  busy?: string;
}

interface Pending {
  target: Target;
  /** The ⋯ menu, while it's open. */
  menu?: NoteMenu;
  /** When a new note's element was picked, for its time in a flow being recorded. */
  openedAt?: number;
  /** Element the popover points at; null for an area with no elements. */
  anchor: Element | null;
  /** A new element note's elements, in the order of `target.elements`. */
  els?: Element[];
  /** A new area note: the scroll position its rect was measured at. */
  scroll?: { x: number; y: number };
  /** Set when viewing or editing a saved annotation. */
  editing?: string;
  /** Set when viewing a teammate's note: read-only. */
  team?: TeamNote;
  /** Opened from the question alert: the card sits where the alert was, at the right side. */
  docked?: 'top' | 'bottom';
  /** What the user typed so far; kept when the popover redraws. */
  draft?: string;
  /** Values of the extra note fields the user changed. */
  values?: NoteFieldValues;
  /** The answer being typed to the agent's question. */
  answer?: string;
  /** The follow-up being typed on a sent note. */
  followUp?: string;
  /** Asking whether deleting the note also deletes what it was filed as (a Jira issue). */
  confirmDelete?: boolean;
  /** That record is being deleted. */
  deleting?: boolean;
  /** The ticket fields as the tester has them now; undefined until the form or a draft sets them. */
  report?: NoteReport;
  /** The ticket-fields form is open. */
  form?: boolean;
  /** Improve: drafting, the draft to confirm, or what went wrong. */
  improve?: { state: 'working' | 'ready' | 'error' | 'connect' | 'updating'; draft?: ImproveDraft; error?: string; run: number };
  /** A new note with its screenshot and details, made for Improve before saving, so saving doesn't capture again. */
  enriched?: Annotation;
}

/** A note's page as a short path, e.g. "/orders". */
function pagePath(a: Annotation): string {
  try { return new URL(a.page.url).pathname + (a.page.hashRoute ?? ''); } catch { return a.page.url; }
}

/** Whether a note was made on the page that's open (see `onPage`: path, hash route, kept URL parameters). */
function onThisPage(a: Annotation, linked: ReadonlySet<string> = new Set()): boolean {
  return onPage(a, location.href, { anyOrigin: linked.has(noteOrigin(a)) });
}

function noteOrigin(a: Annotation): string {
  try { return new URL(a.page.url).origin; } catch { return ''; }
}

/** A pin on the page, and the issue key beside it when the note was filed. */
interface PinEntry { pin: HTMLButtonElement; tag: HTMLAnchorElement | null; x: number; y: number; open: () => void; a: Annotation }

const DRAG_THRESHOLD = 6;

/** Writes a property only when it differs, so a redraw doesn't touch what didn't change. */
function setIfChanged<E extends HTMLElement, K extends 'className' | 'title' | 'textContent' | 'href'>(el: E, key: K, value: string): void {
  const rec = el as unknown as Record<string, string>;
  if (rec[key] !== value) rec[key] = value;
}
const STATUS_LABEL: Record<Annotation['status'], string> = {
  draft: 'Draft', pending: 'Sent, waiting', acknowledged: 'The agent is working', resolved: 'Resolved', dismissed: 'Dismissed',
};

/**
 * Who works on a note sent to a two-way handler, from its label: "Send to Codex" is "Codex",
 * and Claude Code is just "Claude". "The agent" when it's unknown.
 */
export function agentWho(handlers: readonly Pick<Handler, 'name' | 'label' | 'twoWay'>[], a: Pick<Annotation, 'sentTo'>): string {
  const hd = handlers.find((x) => x.twoWay && a.sentTo?.includes(x.name));
  const name = hd?.label.replace(/^Send to /, '').trim();
  if (!name) return 'The agent';
  return name === 'Claude Code' ? 'Claude' : name === 'Coding agent' ? 'The agent' : name;
}

/** Why a picked teammate's issue has no Send to agent button. */
const NO_AGENT = "To send it to your coding agent, turn on the coding agent in this site's settings.";
const workingLabel = (who: string) => `${who} is working`;
const statusLabel = (a: Annotation, who = 'The agent') => (a.ask ? (a.ask.kind === 'permission' ? 'Needs your OK' : 'Needs your answer')
  // Posted with nothing to link to (a Slack webhook): not a draft any more.
  : a.status === 'draft' && filedUnlinked(a).length ? 'Posted' : a.status === 'acknowledged' ? workingLabel(who) : STATUS_LABEL[a.status]);
/** Up to two initials for a name: "Ada Lovelace" is AL, "ada" is A. */
const initials = (name: string) => name.trim().split(/\s+/).filter(Boolean).slice(0, 2).map((w) => [...w][0]!.toUpperCase()).join('');
/**
 * A teammate's issue: done, picked by the user, picked by someone else, or free to pick (the
 * tracker said nobody has it). With no word on the assignee, none of these.
 */
const teamState = (t: TeamNote) => t.done ? 'done' : t.yours?.assignee ? 'mine' : t.assignee ? 'taken' : t.assignee === null ? 'free' : '';
/** Labels for the flow's actions on a team card while they run. */
const TEAM_BUSY: Record<TeamAction, string> = {
  pick: 'Picking…', release: 'Releasing…', start: 'Starting…', review: 'Moving to review…', resolve: 'Resolving…', reopen: 'Sending back…',
};
/** Pin classes: the status tint, plus whether the agent is working on it or waiting on the user. */
const pinState = (a: Annotation) => `s-${a.status}${a.ask ? ' asking' : a.status === 'acknowledged' ? ' working' : ''}`;
const THEMES: Array<[ToolbarTheme, string]> = [['dark', 'Dark'], ['light', 'Light'], ['system', 'System']];
const POSITIONS: Array<[ToolbarPosition, string]> = [
  ['bottom-right', 'Bottom right'], ['bottom-left', 'Bottom left'], ['top-right', 'Top right'], ['top-left', 'Top left'],
];

function primaryInfo(t: Target): ElementInfo | undefined {
  return t.kind === 'text' ? t.element : t.elements[0];
}

const KIND_ICON: Record<Target['kind'], IconName> = { element: 'code', text: 'text', area: 'area' };

function handlerIcon(hd: Handler): IconName {
  if (/copy|clipboard/i.test(hd.name)) return 'copy';
  if (/export|download/i.test(hd.name)) return 'download';
  if (/mcp|claude|agent/i.test(hd.name)) return 'agent';
  if (/jira|linear|github|gitlab|clickup|azure|devops|issue/i.test(hd.name)) return 'tracker';
  return 'send';
}

/**
 * The screenshot zoomed in on the noted element and its callout, so the
 * highlight is visible at popover size. Click for the full image.
 */
function shotPreview(shot: NonNullable<Annotation['screenshot']>, n?: number): HTMLElement {
  const view = h('button', {
    class: 'shot-view', type: 'button', 'aria-label': n ? `Screenshot ${n} of this note. Open full size` : 'Screenshot attached to this note. Open full size', title: 'Open full size',
    onclick: () => {
      const w = window.open();
      if (w) { w.document.title = 'Screenshot'; const img = w.document.createElement('img'); img.src = shot.dataUrl; img.style.maxWidth = '100%'; w.document.body.append(img); }
    },
  });
  const img = new Image();
  img.onload = () => {
    const W = view.clientWidth || 300, H = view.clientHeight || 150;
    const r = shot.rect;
    // A window around the element, extended below it where the callout usually is.
    const winW = Math.min(img.width, Math.max(r.width * 2.2, img.width * 0.45));
    const scale = Math.min(W / winW, 1.5);
    const cx = r.x + r.width / 2, cy = r.y + r.height / 2 + Math.min(r.height, H / scale / 4);
    const sw = img.width * scale, sh = img.height * scale;
    const x = Math.min(0, Math.max(W - sw, W / 2 - cx * scale));
    const y = Math.min(0, Math.max(H - sh, H / 2 - cy * scale));
    view.style.backgroundImage = `url("${shot.dataUrl}")`;
    view.style.backgroundSize = `${sw}px ${sh}px`;
    view.style.backgroundPosition = `${x}px ${y}px`;
  };
  // Measure after the popover is laid out.
  requestAnimationFrame(() => { img.src = shot.dataUrl; });
  return view;
}

/** One destination's records in a "delete the note too?" prompt. */
export interface UnfilePart { where: string; records: string[]; closes?: boolean; noun?: string }

/**
 * The words of the prompt for deleting a note with what it was filed as: "Also delete SHOP-1 in
 * Jira and close #12 in GitHub?". GitHub issues are closed, not deleted.
 */
export function unfileWords(parts: UnfilePart[]): { question: string; detail: string; both: string; keep: string } {
  const verb = (p: UnfilePart) => (p.closes ? 'close' : 'delete');
  const records = parts.flatMap((p) => p.records);
  const closes = parts.some((p) => p.closes);
  const deletes = parts.some((p) => !p.closes);
  const noun = parts[0]?.noun ?? 'issue';
  const many = records.length > 1;
  return {
    question: `Also ${parts.map((p) => `${verb(p)} ${p.records.join(', ')} in ${p.where}`).join(' and ')}?`,
    detail: closes && deletes ? ' It\'s changed for everyone on the team; deleting can\'t be undone.'
      : closes ? ' It\'s closed as not planned for everyone on the team, and can be reopened.'
      : ' It\'s deleted for everyone on the team and can\'t be undone.',
    both: !many ? `Delete note and ${parts[0]!.closes ? 'close ' : ''}${records[0]}` : closes && !deletes ? `Delete note and close ${noun}s` : closes ? 'Delete note and its records' : `Delete note and ${noun}s`,
    keep: `Keep ${noun}${many ? 's' : ''}`,
  };
}

/** "SHOP-142" for a Jira browse URL, "#1234" for an Azure DevOps work item or a GitHub or GitLab issue, "ENG-12" for Linear, "Slack" for a message; otherwise the last path segment or the host. */
export function linkLabel(url: string): string {
  try {
    const u = new URL(url);
    const workItem = /\/_workitems\/edit\/(\d+)\/?$/.exec(u.pathname);
    if (workItem) return `#${workItem[1]}`;
    if (u.hostname === 'slack.com' || u.hostname.endsWith('.slack.com')) return 'Slack';
    const issue = /^\/[^/]+\/[^/]+\/issues\/(\d+)\/?$/.exec(u.pathname);
    if (u.hostname === 'github.com' && issue) return `#${issue[1]}`;
    // GitLab, on gitlab.com or a self-managed host: /group/sub/project/-/issues/12.
    const gitlab = /\/-\/issues\/(\d+)\/?$/.exec(u.pathname);
    if (gitlab) return `#${gitlab[1]}`;
    const lin = /^\/[^/]+\/issue\/([A-Z][A-Z0-9_]*-\d+)(\/|$)/.exec(u.pathname);
    if (u.hostname === 'linear.app' && lin) return lin[1]!;
    const last = u.pathname.split('/').filter(Boolean).pop();
    return last ? decodeURIComponent(last) : u.host;
  } catch {
    return 'link';
  }
}

function isMacLike(): boolean {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
}

function describeTarget(t: Target): { title: string; sub: string } {
  const name = (e: ElementInfo) => e.component?.name ?? `<${e.tag}>`;
  switch (t.kind) {
    case 'element': {
      const [first] = t.elements;
      if (t.elements.length === 1 && first) {
        return { title: name(first), sub: first.anchors.text ? `“${first.anchors.text}”` : first.selector };
      }
      return { title: `${t.elements.length} elements`, sub: t.elements.map(name).join(', ') };
    }
    case 'text':
      return { title: `Text in ${name(t.element)}`, sub: `“${t.text}”` };
    case 'area': {
      const n = t.elements.length + (t.omitted ?? 0);
      return { title: `Area · ${n} element${n === 1 ? '' : 's'}`, sub: `${Math.round(t.rect.width)}×${Math.round(t.rect.height)}` };
    }
  }
}

export class Toolbar implements ToolbarController {
  private readonly registry: AdapterRegistry;
  private readonly handlers: Handler[];
  private readonly store: AnnotationStore;
  private readonly storage: ToolbarStorage;
  private readonly settingsKey: string;
  private settings: Settings;
  private readonly capture: CaptureOptions;
  private readonly options: InitOptions;
  private saving = false;
  /** A teammate's note to open once it's loaded (openTeamNote). */
  private wantedTeam: string | null = null;
  private wantedSend = false;
  /** A pick or release on its way to the tracker, by the team note's key. */
  private teamBusy: string | null = null;
  private teamBusyAct: TeamAction | null = null;
  /** The team note whose card asks the reporter why it isn't fixed, by key, and what they typed. */
  /** Not fixed, being written: the reason, whether a screenshot of the page goes with it, and while it's taken. */
  private teamReopen: { key: string; text: string; shot: boolean; capturing?: boolean } | null = null;
  private readonly fieldOptions = new Map<string, Array<{ value: string; label: string }>>();
  private readonly fieldState = new Map<string, 'loading' | 'error'>();
  private readonly fieldVisible = new Map<string, boolean>();
  /** The team's rules and the model, from the host; null when the site has no ticket fields. */
  private improveSettings: ImproveSettings | null = null;
  /** Listens for the tester coming back after connecting a model (see `watchConnect`). */
  private connectWatch: (() => void) | null = null;
  /** Each pinned element's clipping ancestors, for `inView`. */
  private clippers = new WeakMap<Element, Element[]>();

  private readonly host: HTMLElement;
  private readonly ui: {
    highlight: HTMLDivElement; label: HTMLDivElement; area: HTMLDivElement; selected: HTMLDivElement;
    pins: HTMLDivElement; marks: HTMLDivElement; focus: HTMLDivElement; ask: HTMLButtonElement; popover: HTMLDivElement; chip: HTMLDivElement; toast: HTMLDivElement; alert: HTMLDivElement;
    dock: HTMLDivElement; panel: HTMLDivElement; bar: HTMLDivElement;
  };
  private readonly root: HTMLDivElement;
  /** Kept because a closed shadow root is unreachable from `host.shadowRoot`. */
  private readonly shadow: ShadowRoot;
  private cursorStyle: HTMLStyleElement | null = null;

  private mode = false;
  private hovered: Element | null = null;
  private hoverToken = 0;
  private selection: Element[] = [];
  private down: { x: number; y: number; el: Element | null; shift: boolean } | null = null;
  private dragging = false;
  private altSelecting = false;
  private pending: Pending | null = null;
  /** The guided tour showing, if any. */
  private tour: Tour | null = null;
  /** The tour ended by going on to the next one, not by Done. */
  private tourOnward = false;
  /** Questions and permission requests already put in front of the user, so each pops up once. */
  private readonly shownAsks = new Set<string>();
  private panel: 'none' | 'list' | 'settings' | 'problems' | 'flow-mode' = 'none';
  /** The next flow records a replay too: the site's default until the tester picks. */
  private flowReplay: boolean | null = null;
  private recordingShortcut = false;
  private readonly anchors = new Map<string, Element | null>();
  /** Each multi-element note's elements, found once and kept while they stay in the page. */
  private readonly targetEls = new Map<string, Element[]>();
  private readonly available = new Map<string, boolean>();
  private readonly sending = new Set<string>();
  /** The latest send per handler; the next one starts after it. */
  private readonly sendQueue = new Map<string, Promise<void>>();
  private toastTimer: ReturnType<typeof setTimeout> | undefined;
  private frame = 0;
  /** Pins kept between redraws, by note ID, so the one under the cursor stays hovered and clickable. */
  private readonly pinEls = new Map<string, PinEntry>();
  /** The pin under the cursor, whose element is outlined. */
  private focusPin: string | null = null;
  /** The note whose pin (or issue key) is under the cursor: it holds still until the cursor leaves or the page scrolls. */
  private heldPin: string | null = null;
  /** A pin in the group of pins that's open (stacked out of its circle), or null. */
  private openGroup: string | null = null;
  /** The circles standing for groups of pins on one spot, by their first pin. */
  private readonly clusterEls = new Map<string, HTMLButtonElement>();
  /** Text the user selected outside annotate mode, offered for a comment by the Comment button. */
  private askRange: Range | null = null;
  /** Where each text note's words are on the page, by note ID ('' for the note being written). */
  private readonly textRanges = new Map<string, Range>();
  private team: TeamNote[] = [];
  /** The recording in progress, or null. */
  private flowRun: FlowRun | null = null;
  private flowCounts: FlowCounts = { error: 0, warning: 0, network: 0 };
  /** Counters that just went up, to pulse once. */
  private flowBumped = new Set<FlowEventKind>();
  private bumpTimer: ReturnType<typeof setTimeout> | undefined;
  /** The problems list: which kind it shows ('all' for every kind), and the problems once loaded. */
  private problems: { kind: FlowEventKind | 'all'; list: FlowEvent[] | null } = { kind: 'all', list: null };
  private flowBusy = false;
  private flowTimer: ReturnType<typeof setInterval> | undefined;
  private flowClock: HTMLElement | null = null;
  /** The form for a recorded flow, until it's sent or discarded. */
  private flowForm: FlowForm | null = null;
  private readonly cleanups: Array<() => void> = [];
  /** Origins whose notes in the store show here too (see InitOptions.linkedOrigins). */
  private readonly linked: ReadonlySet<string>;

  constructor(options: InitOptions) {
    this.options = options;
    this.registry = new AdapterRegistry(options.adapters ?? []);
    this.handlers = (options.handlers ?? []).filter((hd) => hd.schemaVersions.includes(1));
    const prefix = `agentic-ui:${options.project ?? location.origin}`;
    this.storage = options.storage ?? localStorageBackend;
    this.store = new AnnotationStore(`${prefix}:annotations`, this.storage);
    this.linked = new Set(options.linkedOrigins ?? []);
    this.settingsKey = options.settingsKey ?? `${prefix}:settings`;
    const settings = readSettings(this.settingsKey, options.defaults ?? {}, this.storage);
    if (settings instanceof Promise) {
      this.settings = { ...DEFAULT_SETTINGS, ...options.defaults };
      void settings.then((s) => { this.settings = s; this.render(); });
    } else {
      this.settings = settings;
    }
    const ignoreAttribute = options.ignoreAttribute ?? DEFAULT_IGNORE_ATTRIBUTE;

    this.host = document.createElement('agentic-ui-toolbar');
    this.host.setAttribute(ignoreAttribute, '');
    this.capture = { registry: this.registry, ignoreAttribute, exclude: (el) => el === this.host };
    const shadow = this.host.attachShadow({ mode: options.shadowMode ?? 'open' });
    this.shadow = shadow;
    this.ui = {
      highlight: h('div', { class: 'highlight', hidden: true }),
      label: h('div', { class: 'label', hidden: true }),
      area: h('div', { class: 'area', hidden: true }),
      selected: h('div'),
      pins: h('div'),
      marks: h('div'),
      focus: h('div', { hidden: true }),
      ask: h('button', { class: 'ask glass', type: 'button', hidden: true, 'data-action': 'comment-selection', 'aria-label': 'Comment on the selected text' }, icon('notes', 14), 'Comment'),
      popover: h('div', { class: 'popover glass', hidden: true, role: 'dialog' }),
      chip: h('div', { class: 'chip glass', hidden: true }),
      toast: h('div', { class: 'toast', hidden: true, role: 'status' }),
      alert: h('div', { class: 'edge-alert glass', hidden: true, role: 'alert' }),
      dock: h('div', { class: 'dock' }),
      panel: h('div', { class: 'panel glass', hidden: true }),
      bar: h('div', { class: 'bar glass', role: 'toolbar', 'aria-label': 'Agentic UI annotations' }),
    };
    this.ui.dock.append(this.ui.panel, this.ui.chip, this.ui.bar);
    const u = this.ui;
    this.root = h('div', { class: 'root' }, u.marks, u.focus, u.selected, u.highlight, u.label, u.area, u.pins, u.ask, u.popover, u.alert, u.toast, u.dock);
    // Pressing the button must not clear the page's selection before the click.
    u.ask.addEventListener('pointerdown', (e) => e.preventDefault());
    u.ask.addEventListener('mousedown', (e) => e.preventDefault());
    u.ask.addEventListener('click', () => {
      const range = this.askRange;
      this.hideAsk();
      if (range) void this.annotateRange(range);
    });
    shadow.append(h('style', {}, CSS), this.root);
    // Outside <body>: frameworks that own <body> (Next.js) won't remove it on hydration.
    document.documentElement.append(this.host);
    if (options.marker !== false) document.documentElement.setAttribute(MARKER_ATTRIBUTE, MARKER_VERSION);

    this.listen(window, 'keydown', this.onKeyDown, true);
    this.listen(window, 'pointerdown', this.onPointerDown, true);
    // An open group of pins closes back into its circle on a click anywhere else.
    this.listen(window, 'pointerdown', (e: Event) => { if (this.openGroup && !this.inHost(e as PointerEvent)) { this.openGroup = null; this.renderPins(); } }, true);
    this.listen(window, 'pointermove', this.onPointerMove, true);
    this.listen(window, 'pointerup', this.onPointerUp, true);
    for (const type of ['mousedown', 'mouseup', 'click', 'dblclick', 'auxclick']) this.listen(window, type, this.onBlock, true);
    // A held pin follows the page again when it scrolls.
    this.listen(window, 'scroll', () => { this.heldPin = null; this.schedule(); }, { capture: true, passive: true });
    this.listen(window, 'resize', this.schedule);
    // Selecting text outside annotate mode offers a Comment button, once the mouse or keys let go.
    this.listen(window, 'mouseup', () => setTimeout(() => this.offerSelection(), 0));
    this.listen(window, 'keyup', (e: KeyboardEvent) => { if (e.shiftKey || e.key === 'Shift') setTimeout(() => this.offerSelection(), 0); });
    this.listen(document, 'selectionchange', () => { if (this.askRange && (getSelection()?.isCollapsed ?? true)) this.hideAsk(); });
    this.listen(document, 'visibilitychange', () => { if (document.visibilityState === 'visible') { this.refreshAvailability(); this.renderAskAlert(); } });

    // Hot reload replaces DOM nodes: re-locate pins after the page changes.
    let mutationTimer: ReturnType<typeof setTimeout> | undefined;
    const observer = new MutationObserver(() => {
      clearTimeout(mutationTimer);
      mutationTimer = setTimeout(() => this.schedule(), 100);
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    // Layout can move elements without DOM mutations (images loading, transitions).
    const interval = setInterval(() => this.store.all().length > 0 && this.schedule(), 500);
    const availability = setInterval(() => this.refreshAvailability(), 10_000);
    this.cleanups.push(() => { observer.disconnect(); clearTimeout(mutationTimer); clearInterval(interval); clearInterval(availability); });

    this.cleanups.push(this.store.subscribe(() => this.render()), () => this.store.dispose(), () => { clearInterval(this.flowTimer); clearTimeout(this.bumpTimer); });
    if (options.flow?.running) this.setFlow(options.flow.running);
    void this.store.ready.then(() => this.connectHandlers());
    this.refreshAvailability();
    this.render();
    // The bar's tour, once, after the settings (position) and notes have loaded.
    if (options.tours) void this.store.ready.then(() => setTimeout(() => this.offerTour('toolbar'), 600));
  }

  get annotations(): readonly Annotation[] {
    return this.store.all();
  }

  isAnnotating(): boolean {
    return this.mode;
  }

  setAnnotating(on: boolean): void {
    if (on === this.mode) return;
    this.mode = on;
    if (on) {
      this.hideAsk();
      void this.registry.prepare();
      this.cursorStyle = document.createElement('style');
      this.cursorStyle.textContent = PAGE_CURSOR_CSS;
      document.head.append(this.cursorStyle);
    } else {
      this.cursorStyle?.remove();
      this.cursorStyle = null;
      this.hover(null);
      this.selection = [];
      this.down = null;
      this.dragging = false;
      this.ui.area.hidden = true;
    }
    this.render();
  }

  destroy(): void {
    this.tour?.stop();
    this.setAnnotating(false);
    for (const fn of this.cleanups.splice(0)) fn();
    cancelAnimationFrame(this.frame);
    clearTimeout(this.toastTimer);
    this.host.remove();
    if (this.options.marker !== false) document.documentElement.removeAttribute(MARKER_ATTRIBUTE);
  }

  // ---- Tours ----

  startTour(id: TourId): void {
    const steps = this.tourSteps(id);
    if (id === 'toolbar') {
      // The bar's buttons, not the page: annotate mode and open panels step aside while it shows.
      this.setAnnotating(false);
      this.panel = 'none';
      this.render();
    }
    this.tour?.stop();
    const tour = startTour({
      container: this.root,
      label: { toolbar: 'Toolbar tour', note: 'Note card tour', 'saved-note': 'Saved note tour' }[id],
      steps,
      doneLabel: id === 'toolbar' ? 'Start annotating' : 'Got it',
      ...(() => {
        const n = this.options.tours?.next?.(id);
        return n ? { next: { label: n.label, run: () => { this.tourOnward = true; n.run(); } } } : {};
      })(),
      onEnd: (finished) => {
        if (id === 'toolbar') { this.panel = 'none'; this.render(); }
        if (this.tour === tour) this.tour = null;
        this.options.tours?.done(id);
        // "Start annotating" (Done) turns it on; going on to the next tour leaves the page as it is.
        if (id === 'toolbar' && finished && !this.tourOnward) this.setAnnotating(true);
        this.tourOnward = false;
        if (id !== 'toolbar') this.ui.popover.querySelector<HTMLTextAreaElement>('textarea:not([readonly])')?.focus();
      },
    });
    this.tour = tour;
  }

  /** Starts a tour the user hasn't been through yet, unless another is showing. */
  private offerTour(id: TourId): void {
    const host = this.options.tours;
    if (!host || this.tour || !this.host.isConnected) return;
    void Promise.resolve().then(() => host.seen(id)).catch(() => true).then((seen) => {
      if (seen || this.tour || !this.host.isConnected) return;
      // A card's tour needs its card; the bar's waits while a card or recording is in the way.
      if (id !== 'toolbar' && !this.pending) return;
      if (id === 'toolbar' && (this.pending || this.flowRun || this.flowForm)) return;
      this.startTour(id);
    });
  }

  private tourSteps(id: TourId): TourStep[] {
    const bar = (sel: string) => () => this.ui.bar.querySelector(sel);
    const pop = (sel: string) => () => this.ui.popover.hidden ? null : this.ui.popover.querySelector(sel);
    const shortcut = formatShortcut(this.settings.shortcut);
    if (id === 'toolbar') {
      const hasSend = this.enabledHandlers().length > 0;
      /** Opens one of the bar's panels for a step (or closes them), the way its button would. */
      const open = (p: 'none' | 'settings' | 'flow-mode') => () => { if (this.panel !== p) { this.panel = p; this.render(); } };
      const panel = () => (this.ui.panel.hidden ? null : this.ui.panel);
      const flow = this.options.flow;
      const canRecord = !!flow && flow.record !== false;
      const replayOnly = !!flow?.replayOnly;
      return [
        {
          enter: open('none'),
          title: 'Welcome to Agentic UI',
          body: 'This bar lets you point at anything on the page and say what should change. Each note keeps the element, its component and source file, a screenshot and the page details, so whoever fixes it has the context.',
          tips: ['We\'ll open each part as we go. Arrow keys step through; Escape skips.'],
        },
        {
          enter: open('none'), target: bar('[data-action="annotate"]'), title: 'Annotate',
          body: `Turn it on (or press ${shortcut}), then click any element to leave a note on it.`,
          tips: ['Shift-click to note several elements at once', 'Drag to note an area', 'Alt-drag to pick out text', 'Without annotating, select text and press Comment'],
        },
        ...(canRecord ? [{
          enter: open('none'), target: bar('[data-action="flow"]'), optional: true, title: 'Record a flow',
          body: replayOnly
            ? 'Records a replay of this page while you click through a bug: the page itself, not a video, so a developer or their agent can step through what was clicked and what changed. Each click becomes a numbered step. Press again to stop, add a title and send it as one ticket.'
            : 'Records a video of this tab while you click through a bug. Each click becomes a numbered step. Press again to stop, add a title and send it as one ticket.',
        }] : []),
        // The menu exists only where there's a choice of what to record.
        ...(canRecord && flow?.replay ? [{
          enter: open('flow-mode'), target: panel, optional: true, title: 'What a flow records',
          body: 'This menu (the arrow beside Flow) picks Video, or Video + replay. A replay also keeps the page itself, so a developer or their agent can inspect what was clicked and what changed.',
        }] : []),
        ...(canRecord ? [{
          enter: open('none'), target: bar('[data-action="flow"]'), optional: true, title: 'While it records',
          body: 'The button shows the time, and counters appear beside it for errors, warnings and failed requests on the page. Click a counter to see them.',
        }] : []),
        {
          enter: open('none'), target: bar('[data-action="list"]'), title: 'Your notes',
          body: this.options.openNotes ? 'Every note on this site, numbered like its pin on the page. In the extension it opens the side panel with all your notes.' : 'Every note on this site, numbered like its pin on the page.',
          tips: ['A pin\'s colour shows its status: waiting, being worked on, asking you something, fixed or dismissed'],
        },
        hasSend
          ? {
            enter: open('none'), target: bar('[data-handler]'), title: 'Send drafts',
            body: 'One button per place this site\'s notes go: your coding agent, Jira, Azure DevOps, Linear, GitHub, GitLab, Slack, or Copy. It sends every draft not sent there yet.',
          }
          : {
            enter: open('none'), target: bar('[data-action="settings"]'), title: 'Pick where notes go',
            body: 'Notes stay drafts until you send them. Choose a destination for this site in the settings, and a Send button shows up here.',
          },
        {
          enter: open('settings'), target: panel, title: 'Toolbar settings',
          body: 'Move the bar to another corner, switch theme or pin colour, change the shortcut, and choose which Send buttons show. "More" has this tour, all your notes and the extension\'s settings.',
        },
        {
          enter: open('none'), target: bar('[data-action="close"]'), optional: true, title: 'Hide the toolbar',
          body: `Hides it on this tab. Click the extension icon or press ${shortcut} to bring it back.`,
        },
        {
          enter: open('none'),
          title: 'Leave your first note',
          body: 'Start annotating and click anything on this page. Or carry on to the next tour.',
        },
      ];
    }
    if (id === 'note') {
      return [
        {
          target: pop('textarea'), title: 'Say what should change',
          body: 'Write it the way you\'d say it to a teammate. The element, its component and source file, a screenshot and the page details are attached for you.',
        },
        {
          target: pop('[data-action="improve"]'), optional: true, title: 'Improve',
          body: 'Turns a quick note into a clear ticket with AI: a title, Expected and Actual, steps and a severity. You check the draft before it\'s used.',
        },
        {
          target: pop('[data-action="ticket-fields"]'), optional: true, title: 'Expected / Actual',
          body: 'Or fill in the ticket fields yourself: what you expected, what happened, the steps and a severity.',
        },
        {
          target: pop('[data-action="save-note"]'), optional: true, title: 'Add the note',
          body: 'Add note (or the shortcut in the comment box) saves it as a draft with a numbered pin on the page. Drafts wait until you send them, one by one from their card or all together from the bar.',
        },
      ];
    }
    return [
      {
        target: pop('[data-action="send-note"]'), optional: true, title: 'Send just this one',
        body: 'Sends this note to your coding agent now. Its replies and questions show on the pin, and you can answer from here.',
      },
      {
        target: pop('[data-field="followup"]'), optional: true, title: 'Follow up',
        body: 'Not quite right? Add a follow-up and the note goes back to the agent with the conversation so far.',
      },
      {
        target: pop('[data-action="quick-check"]'), optional: true, title: 'Check the fix',
        body: 'Once it\'s deployed, say whether it\'s fixed. Not fixed sends the issue back with what\'s still wrong and a screenshot.',
      },
      {
        target: pop('[data-action="note-menu"]'), optional: true, title: 'More actions',
        body: 'Change the ticket\'s status, take a new screenshot or remove one, and delete the note (and its issue, if you choose).',
      },
    ];
  }

  notify(message: string, error = false): void {
    this.toast(message, error);
  }

  setFlow(run: FlowRun | null): void {
    this.flowRun = run;
    this.flowCounts = run?.counts ?? { error: 0, warning: 0, network: 0 };
    this.flowBumped.clear();
    clearInterval(this.flowTimer);
    if (run) this.flowTimer = setInterval(() => this.tickFlow(), 1000);
    if (!run && this.panel === 'problems') this.panel = 'none';
    this.render();
  }

  setFlowCounts(counts: FlowCounts): void {
    if (!this.flowRun) return;
    const before = this.flowCounts;
    const up = (Object.keys(counts) as FlowEventKind[]).filter((k) => counts[k] > before[k]);
    if (up.length === 0) return;
    this.flowCounts = { ...counts };
    this.flowBumped = new Set(up);
    clearTimeout(this.bumpTimer);
    this.bumpTimer = setTimeout(() => this.flowBumped.clear(), 700);
    if (this.panel === 'problems') void this.loadProblems();
    this.render();
  }

  private openProblems(kind: FlowEventKind | 'all'): void {
    if (this.panel === 'problems' && this.problems.kind === kind) { this.panel = 'none'; this.render(); return; }
    this.panel = 'problems';
    this.problems = { kind, list: this.problems.list };
    this.render();
    void this.loadProblems();
  }

  private async loadProblems(): Promise<void> {
    const list = await this.options.flow?.events?.().catch(() => null);
    if (list) this.problems.list = list;
    if (this.panel === 'problems') this.render();
  }

  private renderProblems(panel: HTMLElement): void {
    const { kind, list } = this.problems;
    panel.append(this.panelHead('Problems while recording'));
    const tabs = h('div', { class: 'problem-tabs', role: 'tablist' });
    for (const k of ['all', 'error', 'warning', 'network'] as const) {
      const n = k === 'all' ? this.flowCounts.error + this.flowCounts.warning + this.flowCounts.network : this.flowCounts[k];
      tabs.append(h('button', {
        class: `btn sm${kind === k ? ' on' : ''}`, role: 'tab', 'aria-selected': String(kind === k),
        onclick: () => { this.problems.kind = k; this.render(); },
      }, k === 'all' ? 'All' : PROBLEM_LABEL[k].title, h('span', { class: 'count' }, n)));
    }
    panel.append(tabs);
    const shown = (list ?? []).filter((e) => kind === 'all' || e.kind === kind);
    if (!list) { panel.append(h('div', { class: 'empty' }, h('span', { class: 'spinner' }))); return; }
    if (shown.length === 0) { panel.append(h('div', { class: 'empty' }, h('strong', {}, 'Nothing so far'))); return; }
    const rows = h('div', { class: 'list problem-list' });
    // Newest first: what just happened is what you're looking for.
    for (const e of shown.slice().reverse()) {
      rows.append(h('div', { class: `problem-row k-${e.kind}` },
        h('span', { class: 'at' }, formatClock(e.t)),
        icon(PROBLEM_LABEL[e.kind].icon, 13),
        h('div', { class: 'what' },
          h('div', { class: 'msg', title: e.message }, e.message),
          e.source || e.page ? h('div', { class: 'src' }, [e.source, e.page].filter(Boolean).join(' · ')) : null),
        e.count > 1 ? h('span', { class: 'times' }, `×${e.count}`) : null));
    }
    panel.append(rows);
  }

  flowStopped(rec: FlowRecording, message?: string, opts?: { waiting?: number }): void {
    this.setFlow(null);
    this.flowForm = { rec, title: '', description: '', busy: null, canSend: [], filed: [], ...(message ? { info: message } : {}), ...(opts?.waiting ? { waiting: opts.waiting } : {}) };
    this.panel = 'none';
    this.render();
    this.focusFlowTitle();
    this.flowSends().forEach((send, i) => {
      void send.available().catch(() => false).then((ok) => { if (this.flowForm?.rec === rec) { this.flowForm.canSend[i] = ok; this.render(); } });
    });
  }

  private flowSends(): FlowSend[] {
    const s = this.options.flow?.send;
    return s ? (Array.isArray(s) ? s : [s]) : [];
  }

  private focusFlowTitle(): void {
    requestAnimationFrame(() => this.ui.panel.querySelector<HTMLInputElement>('[data-field="flow-title"]')?.focus());
  }

  /** Sends to one destination; by default the first that's set up and not sent to yet. */
  private async sendFlow(index?: number): Promise<void> {
    const f = this.flowForm;
    const sends = this.flowSends();
    const i = index ?? sends.findIndex((_, j) => f?.canSend[j] !== false && !f?.filed[j]);
    const send = sends[i];
    if (!f || !send || f.busy !== null || f.filed[i]) return;
    f.busy = i;
    f.error = undefined;
    this.render();
    try {
      f.filed[i] = await send.run(f.rec, { title: f.title.trim(), description: f.description.trim() });
    } catch (err) {
      f.error = err instanceof Error ? err.message : String(err);
    }
    f.busy = null;
    this.render();
  }

  private async discardFlow(): Promise<void> {
    const f = this.flowForm;
    if (!f || f.busy !== null) return;
    f.busy = -1;
    this.render();
    await this.options.flow?.discard?.(f.rec).catch(() => {});
    // Its steps stay as ordinary notes.
    for (const a of this.store.all()) {
      if (a.flow?.id !== f.rec.id) continue;
      this.store.update(a.id, { flow: undefined });
    }
    this.flowForm = null;
    this.render();
    this.toast('Recording discarded.');
  }

  /** Discard all: every recording of the site that wasn't sent, not just the one shown. */
  private async discardAllFlows(): Promise<void> {
    const f = this.flowForm;
    const host = this.options.flow;
    if (!f || f.busy !== null || !host?.discardAll) return;
    f.busy = -1;
    this.render();
    const n = await host.discardAll().catch(() => null);
    for (const a of this.store.all()) if (a.flow) this.store.update(a.id, { flow: undefined });
    this.flowForm = null;
    this.render();
    this.toast(n === null ? 'Couldn\'t discard the recordings. Try again.' : `Discarded ${n} recording${n === 1 ? '' : 's'}.`, n === null);
  }

  private closeFlowForm(): void {
    this.flowForm = null;
    this.render();
  }

  private renderFlowForm(panel: HTMLElement): void {
    const f = this.flowForm!;
    const host = this.options.flow!;
    const sends = this.flowSends();
    const busy = f.busy !== null;
    const sent = f.filed.some(Boolean);
    const length = f.rec.durationMs !== undefined ? `${formatClock(f.rec.durationMs)} · ` : '';
    const steps = this.store.all().filter((a) => a.flow?.id === f.rec.id).length;
    const dest = (send: FlowSend) => send.label.replace(/^Send to /, '');
    const sendButton = (send: FlowSend, i: number, primary: boolean, label = send.label) =>
      h('button', {
        class: `btn sm${primary ? ' primary' : ''}`, 'data-action': 'send-flow', 'data-to': dest(send),
        disabled: busy || f.canSend[i] === false, onclick: () => void this.sendFlow(i),
      }, f.busy === i ? h('span', { class: 'spinner' }) : icon(/claude|agent/i.test(send.label) ? 'agent' : 'tracker', 14), f.busy === i ? 'Sending…' : label);
    panel.classList.add('flow-form');
    panel.append(h('div', { class: 'panel-head' },
      h('h2', {}, icon('record', 15), sent ? 'Flow sent' : f.rec.kept ? 'Replay made' : 'Flow recorded', h('span', { class: 'sub' }, `${length}${formatBytes(f.rec.bytes)}`)),
      sent ? h('button', { class: 'btn icon sm ghost', 'aria-label': 'Close', onclick: () => this.closeFlowForm() }, icon('x', 14)) : null,
    ));

    if (sent) {
      const done = f.filed.filter((r): r is FlowSent => !!r);
      // Where else it can go, with the same title and description.
      const others = sends.map((send, i) => ({ send, i })).filter(({ i }) => !f.filed[i] && f.canSend[i] !== false);
      panel.append(h('div', { class: 'flow-body' },
        ...done.map((r) => h('p', { class: 'flow-done', role: 'status' }, icon('check', 15), r.message)),
        f.error ? h('p', { class: 'flow-error', role: 'alert' }, f.error) : null,
        h('div', { class: 'flow-actions' },
          ...done.filter((r) => r.link).map((r) => h('a', { class: 'btn sm primary', href: r.link!, target: '_blank', rel: 'noopener noreferrer', 'data-action': 'open-flow-issue' }, r.key ? `Open ${r.key}` : 'Open')),
          done.every((r) => r.recordingKept) && host.watch ? h('button', { class: 'btn sm', 'data-action': 'watch-flow', onclick: () => host.watch!(f.rec) }, noVideo(f.rec) ? 'Download the replay' : 'Download the video') : null,
          ...others.map(({ send, i }) => sendButton(send, i, false, send.label.replace(/^Send/, 'Also send'))))));
      return;
    }

    const title = h('input', {
      type: 'text', 'data-field': 'flow-title', placeholder: 'What went wrong, in a few words', maxlength: '255', value: f.title, disabled: busy,
      oninput: (e: Event) => { f.title = (e.target as HTMLInputElement).value; },
      onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); void this.sendFlow(); } },
    });
    const description = h('textarea', {
      'data-field': 'flow-description', placeholder: 'Steps, what you expected, what happened instead (optional)', disabled: busy,
      oninput: (e: Event) => { f.description = (e.target as HTMLTextAreaElement).value; },
    }) as HTMLTextAreaElement;
    description.value = f.description;
    const c = f.rec.counts;
    const problems = c ? (['error', 'warning', 'network'] as const).filter((k) => c[k] > 0).map((k) => `${c[k]} ${c[k] === 1 ? PROBLEM_LABEL[k].one : PROBLEM_LABEL[k].many}`) : [];
    panel.append(h('div', { class: 'flow-body' },
      f.info ? h('p', { class: 'note' }, f.info) : null,
      f.waiting ? h('p', { class: 'note', 'data-flow': 'waiting' }, `${f.waiting} more from earlier ${f.waiting === 1 ? 'is' : 'are'} waiting too. Discard all removes every recording from this site that wasn't sent.`) : null,
      steps ? h('p', { class: 'flow-steps' }, icon('notes', 14), `${steps} numbered step${steps === 1 ? '' : 's'}, with their screenshots.`) : null,
      problems.length ? h('p', { class: 'flow-problems' }, icon('alert', 14), `While recording: ${problems.join(', ')}. They're sent with it.`) : null,
      h('label', {}, h('span', {}, 'Title'), title),
      h('label', {}, h('span', {}, 'Description'), description),
      // Only when nothing can send: a destination that isn't set up isn't news while another works.
      ...(f.canSend.length === sends.length && sends.every((_, i) => f.canSend[i] === false)
        ? sends.map((send) => h('p', { class: 'flow-warn' }, `${dest(send)} isn't set up for this site.`, send.setup ? h('button', { class: 'link', type: 'button', onclick: () => send.setup!() }, 'Set it up') : null))
        : []),
      f.error ? h('p', { class: 'flow-error', role: 'alert' }, f.error) : null,
    ));
    // The first destination that's set up is the main button.
    const main = Math.max(0, sends.findIndex((_, i) => f.canSend[i] !== false));
    panel.append(h('div', { class: 'panel-foot' },
      h('div', { class: 'flow-side' },
        host.watch ? h('button', { class: 'btn sm ghost', 'data-action': 'watch-flow', disabled: busy, onclick: () => host.watch!(f.rec) }, 'Watch') : null,
        host.discard ? h('button', { class: 'btn sm ghost danger', 'data-action': 'discard-flow', disabled: busy, onclick: () => void this.discardFlow() }, 'Discard') : null,
        f.waiting && host.discardAll ? h('button', { class: 'btn sm ghost danger', 'data-action': 'discard-all-flows', disabled: busy, onclick: () => void this.discardAllFlows() }, `Discard all (${f.waiting + 1})`) : null),
      sends.length
        ? h('div', { class: 'flow-sends' }, ...sends.map((send, i) => ({ send, i })).filter(({ i }) => i !== main && f.canSend[i] !== false).map(({ send, i }) => sendButton(send, i, false)), sendButton(sends[main]!, main, true))
        : h('button', { class: 'btn sm primary', onclick: () => this.closeFlowForm() }, 'Done'),
    ));
  }

  private async toggleFlow(): Promise<void> {
    const host = this.options.flow;
    if (!host || host.record === false || this.flowBusy) return;
    this.flowBusy = true;
    this.render();
    try {
      if (!this.flowRun) {
        if (this.panel === 'flow-mode') this.panel = 'none';
        const run = await host.start(this.replayWanted() ? { replay: true } : undefined);
        this.flowBusy = false;
        this.setFlow(run);
      } else {
        const rec = await host.stop();
        this.flowBusy = false;
        this.flowStopped(rec);
      }
    } catch (err) {
      this.flowBusy = false;
      this.render();
      this.toast(err instanceof Error ? err.message : String(err), true);
    }
  }

  private replayWanted(): boolean {
    if (this.options.flow?.replayOnly) return true;
    const offer = this.options.flow?.replay;
    return !!offer && (this.flowReplay ?? offer.on);
  }

  /** What Flow records: a video, or a video and the page's DOM. */
  private renderFlowMode(panel: HTMLElement): void {
    panel.append(this.panelHead('Record a flow'));
    const replay = this.replayWanted();
    const choice = (on: boolean, title: string, sub: string) => h('button', {
      class: `flow-mode${replay === on ? ' on' : ''}`, role: 'menuitemradio', 'aria-checked': String(replay === on), 'data-flow-mode': on ? 'replay' : 'video',
      onclick: () => { this.flowReplay = on; this.panel = 'none'; this.render(); },
    }, h('span', { class: 'radio', 'aria-hidden': 'true' }), h('span', {}, h('span', { class: 'title' }, title), h('span', { class: 'sub' }, sub)));
    panel.append(h('div', { class: 'flow-modes', role: 'menu', 'aria-label': 'What Flow records' },
      choice(false, 'Video', 'A video of this tab. Plays inline in Jira and Slack.'),
      choice(true, 'Video + replay', 'Also records the page itself: a replay anyone can open in a browser, and a record of what was clicked and what changed that coding agents can read. Typed values are masked.')));
  }

  /** Updates the recording time in place: redrawing the bar every second would steal hover and focus. */
  private tickFlow(): void {
    if (this.flowRun && this.flowClock) this.flowClock.textContent = formatClock(Date.now() - this.flowRun.startedAt);
  }

  openNote(id: string): void {
    // Notes and the page may still be loading: look again for a few seconds before showing it without its element.
    let tries = 0;
    const attempt = () => {
      const a = this.store.get(id);
      const el = a ? this.anchorFor(a) : null;
      if ((!a || !el) && tries++ < 15) { setTimeout(attempt, 200); return; }
      if (!a) { this.toast('That note isn\'t on this site any more.', true); return; }
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      this.openPopover({ target: a.target, anchor: el, editing: a.id });
    };
    attempt();
  }

  openTeamNote(key: string, opts?: { send?: boolean }): void {
    this.wantedTeam = key;
    this.wantedSend = !!opts?.send;
    this.showWantedTeam(false);
  }

  /** Opens the note asked for by openTeamNote, if it's here; after a load (`final`), gives up with a message. */
  private showWantedTeam(final: boolean): void {
    const key = this.wantedTeam;
    if (!key) return;
    // The user's own note, filed as that ticket: its numbered pin stands for it, so open that.
    const own = this.store.all().find((a) => this.team.some((t) => t.key === key && t.annotation.id === a.id)
      || Object.values(filedLinks(a)).some((l) => linkLabel(l) === key));
    if (own) {
      this.wantedTeam = null;
      const anchor = this.anchorFor(own);
      anchor?.scrollIntoView({ block: 'center', inline: 'nearest' });
      this.openPopover({ target: own.target, anchor, editing: own.id });
      // Sent from the side panel: the user's copy goes to the agent unless it already went.
      if (this.wantedSend) {
        this.wantedSend = false;
        const agent = this.siteAgent();
        if (!agent) this.toast(NO_AGENT, true);
        else if (isUnsent(own, agent)) void this.sendWith(agent, [own.id]);
      }
      return;
    }
    // A teammate's: on this page, or found on it although the address differs a little (a redirect, a trailing slash).
    const t = this.teamHere().find((x) => x.key === key)
      ?? this.team.find((x) => x.key === key && !this.store.get(x.annotation.id) && this.anchorFor(x.annotation));
    if (!t) {
      if (final) {
        this.wantedTeam = null;
        const listed = this.team.some((x) => x.key === key);
        this.toast(listed
          ? `${key} is for another page, and its element isn't on this one.`
          : `${key} isn't open for you any more: it may be done, or someone else picked it.`, true);
      }
      return;
    }
    this.wantedTeam = null;
    const send = this.wantedSend;
    this.wantedSend = false;
    const anchor = this.anchorFor(t.annotation);
    anchor?.scrollIntoView({ block: 'center', inline: 'nearest' });
    const agent = send && t.yours?.assignee && !t.done ? this.siteAgent() : undefined;
    if (agent) { void this.sendTeamNote(t, agent); return; }
    this.openPopover({ target: t.annotation.target, anchor, team: t });
    if (send) this.toast(t.yours?.assignee ? NO_AGENT : `Pick ${t.key} first, then send it to your agent.`, true);
  }

  /** The site's coding agent, when it's switched on. */
  private siteAgent(): Handler | undefined {
    return this.enabledHandlers().find((hd) => hd.twoWay);
  }

  setTeamNotes(notes: TeamNote[]): void {
    this.team = notes;
    this.showWantedTeam(true);
    const open = this.pending?.team;
    if (open) {
      // The open card follows its note: picked, released, or gone (picked by someone else).
      const fresh = notes.find((t) => t.annotation.id === open.annotation.id && t.key === open.key);
      if (fresh) this.pending!.team = fresh;
      else this.closePopover();
    }
    this.render();
  }

  /** Teammates' notes for this page that aren't already the user's own. */
  private teamHere(): TeamNote[] {
    return this.team.filter((t) => {
      if (this.store.get(t.annotation.id)) return false;
      // Teammates' notes can come from a linked site (staging's, shown on localhost): same paths, another origin.
      return onPage(t.annotation, location.href, { anyOrigin: true });
    });
  }

  async send(handler: string, ids?: string[]): Promise<void> {
    const hd = this.handlers.find((x) => x.name === handler);
    if (hd) await this.sendWith(hd, ids);
  }

  /** Hides the toolbar, pins and highlights for a screenshot. Resolves once the page has repainted. */
  private async hideUi(): Promise<() => void> {
    this.host.style.setProperty('visibility', 'hidden', 'important');
    this.cursorStyle?.remove();
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    return () => {
      this.host.style.removeProperty('visibility');
      if (this.cursorStyle) document.head.append(this.cursorStyle);
    };
  }

  // ---- Events ----

  private listen(target: EventTarget, type: string, fn: (e: never) => unknown, opts?: boolean | AddEventListenerOptions): void {
    const bound = fn.bind(this) as EventListener;
    target.addEventListener(type, bound, opts);
    this.cleanups.push(() => target.removeEventListener(type, bound, opts));
  }

  private inHost(e: Event): boolean {
    return e.composedPath().includes(this.host);
  }

  private nodeInHost(node: Node | null): boolean {
    for (let n = node; n; n = n.parentNode ?? (n instanceof ShadowRoot ? n.host : null)) if (n === this.host) return true;
    return false;
  }

  /** The element under the event, looking into the app's open shadow roots. */
  private eventElement(e: Event): Element | null {
    const t = e.composedPath()[0];
    if (t instanceof Element) return t;
    return t instanceof Node ? t.parentElement : null;
  }

  private onKeyDown(e: KeyboardEvent): void {
    // A tour takes the keys (Escape ends it, arrows step through) until it's done.
    if (this.tour) return;
    if (this.recordingShortcut) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') { this.recordingShortcut = false; this.render(); return; }
      const s = shortcutFromEvent(e);
      if (s) {
        this.settings = { ...this.settings, shortcut: s };
        saveSettings(this.settingsKey, this.settings, this.storage);
        this.recordingShortcut = false;
        this.render();
      }
      return;
    }
    const inside = this.inHost(e);
    // A closed shadow root hides its nodes from composedPath(), so also ask the root what has focus.
    const typing = inside && (e.composedPath()[0] instanceof HTMLTextAreaElement || this.shadow.activeElement instanceof HTMLTextAreaElement);
    if (typing) return; // the textarea handles its own keys

    if (matchesShortcut(e, this.settings.shortcut)) {
      e.preventDefault();
      e.stopPropagation();
      const sel = window.getSelection();
      if (!this.mode && sel && !sel.isCollapsed && !this.nodeInHost(sel.anchorNode)) void this.annotateSelection().catch((err: unknown) => this.annotateFailed(err));
      else this.setAnnotating(!this.mode);
      return;
    }
    if (e.key === 'Escape') {
      // An open ⋯ menu closes first, back to its button; the card stays.
      if (this.pending?.menu) {
        if (!this.pending.menu.busy) {
          this.pending.menu = undefined;
          this.renderPopover();
          this.ui.popover.querySelector<HTMLElement>('[data-action="note-menu"]')?.focus();
        }
      } else if (this.pending) this.closePopover();
      else if (!this.ui.ask.hidden) { this.hideAsk(); getSelection()?.removeAllRanges(); }
      else if (this.selection.length > 0) { this.selection = []; this.render(); }
      else if (this.openGroup) { this.openGroup = null; this.renderPins(); }
      else if (this.panel !== 'none') { this.panel = 'none'; this.render(); }
      else if (this.mode) this.setAnnotating(false);
      else return;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.key === 'Enter' && this.mode && !this.pending && this.selection.length > 0 && !inside) {
      e.preventDefault();
      e.stopPropagation();
      void this.annotateElements(this.selection, this.selection[this.selection.length - 1] ?? null).catch((err: unknown) => this.annotateFailed(err));
    }
  }

  /** While annotating, the app must not react to clicks. Alt-drag text selection still works. */
  private onBlock(e: MouseEvent): void {
    if (!this.mode || this.inHost(e)) return;
    if (this.altSelecting && (e.type === 'mousedown' || e.type === 'mouseup')) return;
    e.preventDefault();
    e.stopPropagation();
  }

  private onPointerDown(e: PointerEvent): void {
    // A click anywhere outside an open card closes it; while annotating, the click does nothing else.
    if (this.pending && !this.inHost(e) && e.button === 0 && this.closesOnClickAway(this.pending)) {
      this.closePopover();
      if (this.mode) { e.preventDefault(); e.stopPropagation(); }
      return;
    }
    if (!this.mode || this.inHost(e) || e.button !== 0) return;
    if (this.pending) { e.preventDefault(); e.stopPropagation(); return; }
    if (e.altKey) { this.altSelecting = true; this.hover(null); return; }
    e.preventDefault();
    e.stopPropagation();
    this.down = { x: e.clientX, y: e.clientY, el: this.eventElement(e), shift: e.shiftKey };
  }

  private onPointerMove(e: PointerEvent): void {
    if (!this.mode || this.pending || this.altSelecting) return;
    if (this.down) {
      const dx = e.clientX - this.down.x, dy = e.clientY - this.down.y;
      if (!this.dragging && Math.hypot(dx, dy) > DRAG_THRESHOLD) { this.dragging = true; this.hover(null); }
      if (this.dragging) {
        const r = this.dragRect(e);
        this.ui.area.hidden = false;
        place(this.ui.area, r.x, r.y, r.width, r.height);
      }
      return;
    }
    this.hover(this.inHost(e) ? null : this.eventElement(e));
  }

  private onPointerUp(e: PointerEvent): void {
    if (!this.mode) return;
    if (this.altSelecting) {
      this.altSelecting = false;
      setTimeout(() => void this.annotateSelection().catch((err: unknown) => this.annotateFailed(err)), 0);
      return;
    }
    const down = this.down;
    if (!down) return;
    e.preventDefault();
    e.stopPropagation();
    this.down = null;
    if (this.dragging) {
      this.dragging = false;
      this.ui.area.hidden = true;
      const rect = this.dragRect(e, down);
      if (rect.width >= 4 && rect.height >= 4) void this.annotateArea(rect).catch((err: unknown) => this.annotateFailed(err));
      return;
    }
    const el = down.el;
    if (!el || this.nodeInHost(el)) return;
    if (down.shift) {
      this.selection = this.selection.includes(el) ? this.selection.filter((s) => s !== el) : [...this.selection, el];
      this.render();
      return;
    }
    const els = this.selection.includes(el) ? this.selection : [...this.selection, el];
    void this.annotateElements(els, el).catch((err: unknown) => this.annotateFailed(err));
  }

  private dragRect(e: PointerEvent, from = this.down!): Rect {
    const x = Math.min(from.x, e.clientX), y = Math.min(from.y, e.clientY);
    return { x, y, width: Math.abs(e.clientX - from.x), height: Math.abs(e.clientY - from.y) };
  }

  private hover(el: Element | null): void {
    if (el === this.hovered) return;
    this.hovered = el;
    const token = ++this.hoverToken;
    if (!el) { this.ui.highlight.hidden = true; this.ui.label.hidden = true; return; }
    const tag = el.tagName.toLowerCase();
    this.ui.label.textContent = tag;
    this.positionHover();
    void this.registry.resolve(el).then((c) => {
      if (token === this.hoverToken && c?.name) this.ui.label.textContent = `${c.name} · ${tag}`;
      this.positionHover();
    }).catch(() => {});
  }

  private positionHover(): void {
    const el = this.hovered;
    if (!el || !el.isConnected) { this.ui.highlight.hidden = true; this.ui.label.hidden = true; return; }
    const r = el.getBoundingClientRect();
    this.ui.highlight.hidden = false;
    this.ui.label.hidden = false;
    place(this.ui.highlight, r.x, r.y, r.width, r.height);
    const labelY = r.y >= 26 ? r.y - 24 : r.bottom + 4;
    place(this.ui.label, Math.max(4, Math.min(r.x, innerWidth - this.ui.label.offsetWidth - 4)), labelY);
  }

  // ---- Capture ----

  /** A note that couldn't be started: say so, rather than a click that does nothing. */
  private annotateFailed(err: unknown): void {
    console.error('[agentic-ui] opening the note failed', err);
    this.toast(`Couldn't open a note there: ${err instanceof Error ? err.message : String(err)}`, true);
    this.render();
  }

  private async annotateElements(els: Element[], anchor: Element | null): Promise<void> {
    this.selection = [];
    // Like elementTarget, but keeps the live elements that made it in, in step with target.elements.
    const infos = await Promise.all(els.map((el) => captureElement(el, this.capture)));
    const kept = els.filter((_, i) => infos[i]);
    const elements = infos.filter((e): e is ElementInfo => e !== null);
    if (!elements.length) { this.toast("That element can't be annotated (it's ignored or a password field).", true); this.render(); return; }
    this.openPopover({ target: { kind: 'element', elements }, anchor: anchor && kept.includes(anchor) ? anchor : kept[0] ?? null, els: kept });
  }

  private async annotateArea(rect: Rect): Promise<void> {
    const target = await areaTarget(rect, document, this.capture);
    const first = target.kind === 'area' ? target.elements[0] : undefined;
    this.openPopover({ target, anchor: first ? relocate(first) : null, scroll: { x: scrollX, y: scrollY } });
  }

  private async annotateSelection(): Promise<void> {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
    await this.annotateRange(sel.getRangeAt(0).cloneRange());
  }

  private async annotateRange(range: Range): Promise<void> {
    if (this.nodeInHost(range.commonAncestorContainer)) return;
    const target = await textTarget(range, this.capture);
    if (!target || target.kind !== 'text') { this.toast("That text can't be annotated.", true); return; }
    window.getSelection()?.removeAllRanges();
    this.hideAsk();
    // The exact words, for the highlight and the screenshot; found again by text after a reload.
    this.textRanges.set('', range);
    this.openPopover({ target, anchor: relocate(target.element) });
  }

  // ---- Comment button on selected text ----

  /** Shows the Comment button over the selected text, or hides it when there's nothing to offer. */
  private offerSelection(): void {
    const sel = getSelection();
    if (this.mode || this.pending || !sel || sel.isCollapsed || sel.rangeCount === 0) { this.hideAsk(); return; }
    const range = sel.getRangeAt(0);
    const node = range.commonAncestorContainer;
    const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    // Not in our own UI, not while typing in the page's fields, and only real text.
    const editing = el?.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]');
    if (!el || this.nodeInHost(node) || editing || !range.toString().trim()) { this.hideAsk(); return; }
    this.askRange = range.cloneRange();
    this.ui.ask.hidden = false;
    this.positionAsk();
  }

  private hideAsk(): void {
    this.askRange = null;
    this.ui.ask.hidden = true;
  }

  /** Centered above the selection, or below it near the top of the window. */
  private positionAsk(): void {
    const range = this.askRange;
    if (!range || this.ui.ask.hidden) return;
    const r = range.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) { this.hideAsk(); return; }
    const w = this.ui.ask.offsetWidth || 100, ht = this.ui.ask.offsetHeight || 30;
    const x = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), innerWidth - w - 8);
    const y = r.top - ht - 8 >= 8 ? r.top - ht - 8 : r.bottom + 8;
    place(this.ui.ask, x, y);
  }

  // ---- Text notes: their words on the page ----

  /**
   * Where a text note's words are now: the cached range while it still holds the same
   * text, else found again inside the note's element. Null for other notes, or when the
   * words are gone from the page.
   */
  private textRangeOf(key: string, target: Target, anchor: Element | null): Range | null {
    if (target.kind !== 'text') return null;
    const want = target.text.replace(/\s+/g, ' ').trim();
    const cached = this.textRanges.get(key);
    if (cached && cached.startContainer.isConnected && cached.toString().replace(/\s+/g, ' ').trim().startsWith(want)) return cached;
    const found = anchor?.isConnected ? findText(anchor, target.text) : null;
    if (found) this.textRanges.set(key, found); else this.textRanges.delete(key);
    return found;
  }

  /** A soft highlight on every text note's words, stronger on the note that's open. */
  private renderMarks(): void {
    clear(this.ui.marks);
    const draw = (range: Range, on: boolean) => {
      const seen = new Set<string>();
      for (const r of range.getClientRects()) {
        const k = `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)},${Math.round(r.height)}`;
        if (r.width < 1 || r.height < 1 || seen.has(k)) continue;
        seen.add(k);
        const box = h('div', { class: on ? 'mark on' : 'mark' });
        place(box, r.x, r.y, r.width, r.height);
        this.ui.marks.append(box);
      }
    };
    for (const a of this.store.all()) {
      if (a.target.kind !== 'text') continue;
      const range = this.textRangeOf(a.id, a.target, this.anchorFor(a));
      if (range) draw(range, this.pending?.editing === a.id);
    }
    for (const t of this.teamHere()) {
      if (t.annotation.target.kind !== 'text') continue;
      const range = this.textRangeOf(`t:${t.annotation.id}`, t.annotation.target, this.anchorFor(t.annotation));
      if (range) draw(range, this.pending?.team?.annotation.id === t.annotation.id);
    }
    const p = this.pending;
    if (p && !p.editing && !p.team && p.target.kind === 'text') {
      const range = this.textRangeOf('', p.target, p.anchor);
      if (range) draw(range, true);
    }
  }

  // ---- Popover ----

  private openPopover(p: Pending): void {
    this.hideAsk();
    if (!p.editing && !p.team) p.openedAt ??= Date.now();
    if (!p.editing && !p.team && p.target.kind !== 'text') this.textRanges.delete('');
    this.pending = p;
    this.hover(null);
    this.panel = 'none';
    this.render();
    this.ui.popover.querySelector('textarea')?.focus();
    this.prepareFields();
    this.prepareImprove();
    // The card's tour the first time one opens; after Improve and the fields have had a moment to show.
    if (this.options.tours && !p.team) {
      const id: TourId = p.editing ? 'saved-note' : 'note';
      setTimeout(() => { if (this.pending === p) this.offerTour(id); }, 450);
    }
  }

  /** Works out which extra fields to show and loads select choices, redrawing the popover when ready. */
  private prepareFields(): void {
    for (const f of this.options.noteFields ?? []) {
      void Promise.resolve().then(() => f.visible?.() ?? true).catch(() => false).then((v) => {
        if (this.fieldVisible.get(f.id) !== v) { this.fieldVisible.set(f.id, v); if (this.pending) this.renderPopover(); }
      });
      // Reload every time so changed settings show up; redraw only if the list changed.
      if (f.kind === 'select' && f.options && this.fieldState.get(f.id) !== 'loading') {
        this.fieldState.set(f.id, 'loading');
        f.options().then(
          (opts) => {
            const changed = JSON.stringify(this.fieldOptions.get(f.id)) !== JSON.stringify(opts);
            this.fieldOptions.set(f.id, opts);
            this.fieldState.delete(f.id);
            if (this.pending && changed) this.renderPopover();
          },
          () => { this.fieldState.set(f.id, 'error'); if (this.pending) this.renderPopover(); },
        );
      }
    }
  }

  private fieldValue(f: NoteField, existing: Annotation | undefined): string | boolean {
    const v = this.pending?.values?.[f.id];
    if (v !== undefined) return v;
    try { return f.initial(existing ?? null); } catch { return f.kind === 'checkbox' ? false : ''; }
  }

  /** Extra fields shown for a new note (`existing` undefined) or the note being edited. */
  private shownFields(existing: Annotation | undefined): NoteField[] {
    const on = new Set(this.enabledHandlers().map((hd) => hd.name));
    return (this.options.noteFields ?? []).filter((f) => (this.fieldVisible.get(f.id) ?? false) && !(existing && f.newOnly) && (!f.handler || on.has(f.handler)));
  }

  private fieldControls(existing: Annotation | undefined): HTMLElement | null {
    const fields = this.shownFields(existing);
    if (fields.length === 0) return null;
    const set = (f: NoteField, v: string | boolean) => { if (this.pending) this.pending.values = { ...this.pending.values, [f.id]: v }; };
    const controls = fields.map((f) => {
      const id = `aui-field-${f.id}`;
      const value = this.fieldValue(f, existing);
      if (f.kind === 'checkbox') {
        const box = h('input', { type: 'checkbox', id, checked: value === true, 'data-field': f.id, onchange: () => set(f, box.checked) });
        return h('label', { class: 'nf-check', for: id }, box, h('span', {}, f.label));
      }
      const list = this.fieldOptions.get(f.id) ?? [];
      const state = this.fieldState.get(f.id);
      const loading = !this.fieldOptions.has(f.id) && state !== 'error';
      // Keep the current value selectable while choices load.
      const known = list.some((o) => o.value === value);
      const select = h('select', { id, 'data-field': f.id, onchange: () => set(f, select.value), disabled: loading && !known },
        ...(known || value === '' ? [] : [h('option', { value: String(value), selected: true }, loading ? 'Loading…' : String(value))]),
        ...list.map((o) => h('option', { value: o.value, selected: o.value === value }, o.label)));
      return h('label', { class: 'nf-select', for: id }, h('span', {}, f.label),
        h('span', { class: 'select' }, select, icon('chevron', 14)),
        state === 'error' ? h('span', { class: 'nf-error' }, "Couldn't load choices") : null);
    });
    return h('div', { class: 'note-fields' }, ...controls);
  }

  /** The note with every visible extra field's value applied. */
  private withFields(a: Annotation, existing: Annotation | undefined): { note: Annotation; values: NoteFieldValues } {
    let note = a;
    const values: NoteFieldValues = {};
    for (const f of this.shownFields(existing)) {
      const v = this.fieldValue(f, existing);
      values[f.id] = v;
      if (f.apply) { try { note = f.apply(note, v); } catch { /* keep the note as it is */ } }
    }
    return { note, values };
  }

  /**
   * Whether a click away may close the card: not while it's working, and not when closing would
   * lose something typed (a new note, an edited comment or fields, a follow-up, a reason).
   */
  private closesOnClickAway(p: Pending): boolean {
    if (p.deleting || p.improve || p.menu?.busy || this.saving || this.teamBusy) return false;
    if (this.teamReopen?.text.trim()) return false;
    if (p.followUp?.trim() || p.report !== undefined) return false;
    const draft = p.draft?.trim();
    if (!p.editing) return !!p.team || !draft;
    return draft === undefined || draft === (this.store.get(p.editing)?.comment ?? '').trim();
  }

  private closePopover(): void {
    this.pending = null;
    this.render();
  }

  /** A new note before its screenshot and details: the comment, page and target, and its step when a flow is recording. */
  private baseNote(p: Pending, text: string): Annotation {
    let a = createAnnotation({ comment: text, page: pageInfo(window, this.registry), target: p.target });
    // While recording, a note is the flow's next step, timed from when its element was picked.
    const run = this.flowRun;
    if (run) {
      const step = Math.max(0, ...this.store.all().filter((x) => x.flow?.id === run.id).map((x) => x.flow!.step)) + 1;
      a = { ...a, flow: { id: run.id, step, t: Math.max(0, (p.openedAt ?? Date.now()) - run.startedAt) } };
    }
    return a;
  }

  /** Adds the host's extras (screenshot, build, details) to a new note. On failure the note goes without them. */
  private async enrichNew(p: Pending, a: Annotation): Promise<Annotation> {
    if (!this.options.enrich) return a;
    try {
      const words = this.textRangeOf(p.editing ?? '', p.target, p.anchor);
      const t = p.target;
      return await this.options.enrich(a, {
        // The first element, as everywhere else (pins, tickets), not the last one clicked.
        anchor: p.els?.[0] ?? p.anchor,
        color: this.settings.color || DEFAULT_ANNOTATION_COLOR,
        hideUi: () => this.hideUi(),
        region: () => {
          // An area is the dragged rectangle, moved with any scrolling since.
          if (t.kind === 'area') {
            const s = p.scroll ?? { x: scrollX, y: scrollY };
            return { x: t.rect.x - (scrollX - s.x), y: t.rect.y - (scrollY - s.y), width: t.rect.width, height: t.rect.height };
          }
          if (!words?.startContainer.isConnected) return null;
          const r = words.getBoundingClientRect();
          return r.width || r.height ? { x: r.x, y: r.y, width: r.width, height: r.height } : null;
        },
        regions: () => (p.els && p.els.length > 1 ? p.els.map((el, i) => {
          const r = el.getBoundingClientRect();
          return { x: r.x, y: r.y, width: r.width, height: r.height, n: i + 1, on: el.isConnected && (r.width > 0 || r.height > 0) };
        }).filter((r) => r.on).map(({ on: _, ...r }) => r) : []),
      });
    } catch {
      return a; // save without the extras
    }
  }

  /** The ticket fields the tester has in the popover, with the team's severity mapping; none when empty. */
  private withReport(a: Annotation, p: Pending): Annotation {
    if (p.report === undefined) return a;
    const rules = this.improveSettings?.rules;
    const report = rules ? applyRules(a, p.report, rules, { formatTitle: false }) : p.report;
    if (emptyReport(report)) { const { report: _r, ...rest } = a; return rest as Annotation; }
    return { ...a, report };
  }

  /** Required sections the note is missing, by label. */
  private missing(p: Pending, existing: Annotation | undefined): string[] {
    const rules = this.improveSettings?.rules;
    return rules ? missingSections(p.report ?? existing?.report, rules) : [];
  }

  /** Every new note gets a draft before it's added (the team's "Improve on every note"). */
  private autoImprove(p: Pending): boolean {
    const s = this.improveSettings;
    return !!s?.model && !!s.rules.improveEvery && !p.editing && !p.improve && p.report === undefined;
  }

  private async save(comment: string): Promise<void> {
    const p = this.pending;
    const text = comment.trim();
    if (!p || !text || this.saving) return;
    if (this.autoImprove(p)) { void this.improve(text); return; }
    const existing = p.editing ? this.store.get(p.editing) : undefined;
    if (this.missing(p, existing).length) { p.form = true; this.renderPopover(); return; }
    if (p.editing) {
      if (!existing) return;
      const { note, values } = this.withFields(this.withReport({ ...existing, comment: text }, p), existing);
      this.store.update(p.editing, note);
      this.pending = null;
      this.render();
      this.options.afterSave?.(note, values, this);
      return;
    }
    // Improve already captured the screenshot and details: keep them, with the comment as it is now.
    const enriched = p.enriched;
    const fields = this.withFields(this.withReport(enriched ? { ...enriched, comment: text } : this.baseNote(p, text), p), undefined);
    let a = fields.note;
    this.pending = null;
    this.render();
    if (!enriched && this.options.enrich) {
      this.saving = true;
      try { a = await this.enrichNew(p, a); } finally { this.saving = false; }
    }
    // The pin sits on the first element, where it is found again after a reload.
    this.anchors.set(a.id, p.els?.[0] ?? p.anchor);
    if (p.els && p.els.length > 1) this.targetEls.set(a.id, p.els);
    const words = this.textRanges.get('');
    if (words && p.target.kind === 'text') this.textRanges.set(a.id, words);
    this.textRanges.delete('');
    this.store.add(a);
    this.options.afterSave?.(a, fields.values, this);
  }

  // ---- Improve ----

  /** Loads the team's rules and the model each time a popover opens, redrawing when they change. */
  private prepareImprove(): void {
    const host = this.options.improve;
    if (!host) return;
    void host.settings().catch(() => null).then((s) => {
      const changed = JSON.stringify(s) !== JSON.stringify(this.improveSettings);
      this.improveSettings = s;
      const p = this.pending;
      // The tester connected a model from the "Connect AI" card: do what they asked for.
      if (p?.improve?.state === 'connect' && s?.model) { p.improve = undefined; void this.improve(p.draft ?? ''); return; }
      if (changed && p) this.renderPopover();
    });
  }

  /** While the "Connect AI" card is open, coming back to the page checks for the new model. */
  private watchConnect(): void {
    if (this.connectWatch) return;
    this.connectWatch = () => {
      if (this.pending?.improve?.state !== 'connect') { this.stopConnectWatch(); return; }
      if (document.visibilityState === 'visible') this.prepareImprove();
    };
    window.addEventListener('focus', this.connectWatch);
    document.addEventListener('visibilitychange', this.connectWatch);
  }

  private stopConnectWatch(): void {
    if (!this.connectWatch) return;
    window.removeEventListener('focus', this.connectWatch);
    document.removeEventListener('visibilitychange', this.connectWatch);
    this.connectWatch = null;
  }

  /**
   * Where Improve can rewrite a sent note: each destination that filed it and can update the
   * record, when the note is the only one there (a batch issue holds other notes too).
   */
  private refilers(a: Annotation | undefined): Array<{ hd: Handler; url: string }> {
    if (!a || a.flow) return [];
    const links = filedLinks(a);
    return this.handlers
      .filter((hd) => hd.refile && links[hd.name])
      .filter((hd) => !this.store.all().some((o) => o.id !== a.id && filedLinks(o)[hd.name] === links[hd.name]))
      .map((hd) => ({ hd, url: links[hd.name]! }));
  }

  /** Use this on a sent note: keeps the draft on the note and rewrites its issues to match. */
  private async refileNote(p: Pending, a: Annotation, draft: NoteReport): Promise<void> {
    const rules = this.improveSettings?.rules;
    const report = rules ? applyRules(a, draft, rules, { formatTitle: false }) : draft;
    const next: Annotation = { ...a, report };
    const targets = this.refilers(a);
    p.improve = { state: 'updating', run: (p.improve?.run ?? 0) + 1 };
    this.renderPopover();
    const errors: string[] = [];
    const done: string[] = [];
    for (const { hd, url } of targets) {
      try {
        const r = await hd.refile!([next], { toMarkdown }, { [a.id]: a.report });
        if (r.ok) done.push(linkLabel(url)); else errors.push(r.message ?? `Couldn't update ${linkLabel(url)}.`);
      } catch (e) {
        errors.push(e instanceof Error ? e.message : String(e));
      }
    }
    // The note keeps the new fields once a record has them, so the two match.
    if (done.length) this.store.update(a.id, { report });
    if (this.pending === p) { p.improve = undefined; p.report = undefined; this.renderPopover(); }
    if (errors.length) this.toast(errors.join(' '), true);
    else this.toast(`Updated ${done.join(' and ')} with the improved ticket.`);
  }

  /** Drafts the ticket fields with the model; the popover shows the draft to confirm. */
  private async improve(text: string, clarified?: { question: string; answer: string }): Promise<void> {
    const p = this.pending;
    const host = this.options.improve;
    if (!p || !host || !text.trim() || p.team) return;
    if (!this.improveSettings?.model) {
      if (!this.improveSettings?.connect) return;
      // No model yet: say what Improve does and offer to connect one. Coming back to the page picks it up.
      p.draft = text;
      p.improve = { state: 'connect', run: (p.improve?.run ?? 0) + 1 };
      this.renderPopover();
      return;
    }
    const run = (p.improve?.run ?? 0) + 1;
    p.draft = text;
    p.improve = { state: 'working', run };
    this.renderPopover();
    const current = () => this.pending === p && p.improve?.run === run;
    try {
      let note: Annotation;
      if (p.editing) {
        const existing = this.store.get(p.editing);
        if (!existing) return;
        note = { ...existing, comment: text.trim() };
      } else {
        // The model sees what the ticket will: the screenshot and details are captured now, once.
        p.enriched ??= await this.enrichNew(p, this.baseNote(p, text.trim()));
        if (!current()) return;
        note = { ...p.enriched, comment: text.trim() };
      }
      const flow = note.flow;
      const flowSteps = flow
        ? this.store.all().filter((x) => x.flow?.id === flow.id && x.flow.step < flow.step).sort((x, y) => x.flow!.step - y.flow!.step).map((x) => x.comment)
        : [];
      const draft = await host.run(note, { flowSteps, ...(clarified ? { clarified } : {}) });
      if (!current()) return;
      p.improve = { state: 'ready', draft, run };
    } catch (e) {
      if (!current()) return;
      p.improve = { state: 'error', error: e instanceof Error ? e.message : String(e), run };
    }
    this.renderPopover();
  }

  /** Use this: keep the draft and save. Edit: open it in the form. Keep mine: drop it. */
  private decide(p: Pending, how: 'use' | 'edit' | 'keep'): void {
    const draft = p.improve?.draft?.report;
    const sent = this.sentImprove(p);
    if (sent && how === 'use') { void this.refileNote(p, sent, { ...draft }); return; }
    p.improve = undefined;
    if (sent) { this.renderPopover(); return; }
    if (how === 'keep') {
      // Kept as the tester wrote it; an empty report marks the draft as answered, so it isn't asked again.
      p.report ??= {};
      this.renderPopover();
      return;
    }
    p.report = { ...draft };
    if (how === 'edit') { p.form = true; this.renderPopover(); this.ui.popover.querySelector<HTMLElement>('[data-report="title"]')?.focus(); return; }
    void this.save(p.draft ?? '');
  }

  /** The sent note Improve is working on, or undefined for a note that isn't sent yet. */
  private sentImprove(p: Pending): Annotation | undefined {
    const a = p.editing ? this.store.get(p.editing) : undefined;
    return a && !isUnsent(a) ? a : undefined;
  }

  private improveCard(p: Pending, imp: NonNullable<Pending['improve']>, existing: Annotation | undefined): HTMLElement {
    const model = this.improveSettings?.model;
    const privacy = model ? h('div', { class: 'imp-privacy' }, model.privacy) : null;
    const sent = this.sentImprove(p);
    const records = sent ? this.refilers(sent).map((x) => linkLabel(x.url)) : [];
    if (imp.state === 'connect') {
      this.watchConnect();
      return h('div', { class: 'imp-card connect', 'data-improve': 'connect' },
        h('div', { class: 'reply-head' }, icon('sparkle', 12), 'Improve with AI'),
        h('div', { class: 'imp-text' }, sent
          ? `Connect an AI and it rewrites ${records.join(' and ') || 'the ticket'} from this note: a clear title, Expected and Actual, steps and a severity. You check the draft before the ticket changes.`
          : 'Connect an AI and it turns this note into a clear ticket: a title, Expected and Actual, steps and a severity. You check the draft before anything is sent.'),
        h('div', { class: 'imp-privacy' }, 'Takes a minute: pick a provider and paste its key. Come back here when you\'re done.'),
        h('div', { class: 'actions' }, h('span', { class: 'spacer' }),
          h('button', { class: 'btn sm ghost', onclick: () => { p.improve = undefined; this.stopConnectWatch(); this.renderPopover(); } }, 'Not now'),
          h('button', {
            class: 'btn sm primary', 'data-action': 'connect-ai',
            onclick: () => this.options.improve?.setup?.(),
          }, icon('sparkle', 13), 'Connect AI')));
    }
    if (imp.state === 'updating') {
      return h('div', { class: 'imp-card working', role: 'status' },
        h('div', { class: 'reply-head' }, h('span', { class: 'spinner' }), `Updating ${records.join(' and ') || 'the ticket'}…`),
        h('div', { class: 'imp-skel' }, h('i'), h('i')));
    }
    if (imp.state === 'working') {
      return h('div', { class: 'imp-card working', role: 'status' },
        h('div', { class: 'reply-head' }, icon('sparkle', 12), `Drafting with ${model?.label ?? 'the model'}…`),
        h('div', { class: 'imp-skel' }, h('i'), h('i'), h('i')),
        privacy,
        h('div', { class: 'actions' }, h('span', { class: 'spacer' }),
          h('button', { class: 'btn sm ghost', onclick: () => { p.improve = undefined; this.renderPopover(); } }, 'Cancel')));
    }
    if (imp.state === 'error') {
      return h('div', { class: 'imp-card error', role: 'alert' },
        h('div', { class: 'reply-head' }, icon('warning', 12), 'Couldn\'t draft'),
        h('div', { class: 'imp-text' }, imp.error ?? 'Something went wrong.'),
        h('div', { class: 'actions' },
          this.options.improve?.setup ? h('button', { class: 'btn sm ghost', onclick: () => this.options.improve!.setup!() }, 'Settings') : null,
          h('span', { class: 'spacer' }),
          h('button', { class: 'btn sm ghost', onclick: () => this.decide(p, 'keep') }, 'Keep mine'),
          h('button', { class: 'btn sm', onclick: () => void this.improve(p.draft ?? '') }, 'Try again')));
    }
    const d = imp.draft!;
    const r = d.report ?? {};
    const rules = this.improveSettings?.rules;
    const question = d.question
      ? h('div', { class: 'imp-question' },
        h('div', { class: 'imp-q' }, d.question),
        h('div', { class: 'imp-opts' },
          ...(d.options ?? []).map((o) => h('button', {
            class: 'btn sm opt', type: 'button',
            onclick: () => void this.improve(p.draft ?? '', { question: d.question!, answer: o }),
          }, o)),
          h('button', { class: 'btn sm ghost opt', type: 'button', onclick: () => { d.question = undefined; this.renderPopover(); } }, 'Skip')))
      : null;
    const severity = rules
      ? h('select', {
        class: 'imp-sev', 'aria-label': 'Severity', title: r.severityReason ?? '',
        onchange: (e: Event) => { r.severity = (e.target as HTMLSelectElement).value || undefined; r.severityReason = r.severity ? 'Changed by the tester.' : undefined; this.renderPopover(); },
      },
      h('option', { value: '', selected: !r.severity }, 'No severity'),
      ...rules.severities.map((s) => h('option', { value: s.name, selected: s.name === r.severity, title: s.definition }, s.name)))
      : null;
    // A sent note's issue is updated even when the team's sections aren't all there: it's already filed.
    const missing = sent ? [] : this.missing({ ...p, report: r }, existing);
    return h('div', { class: 'imp-card ready' },
      h('div', { class: 'reply-head' }, icon('sparkle', 12), 'Suggested ticket'),
      question,
      r.title ? h('div', { class: 'imp-title' }, r.title) : null,
      r.summary ? h('div', { class: 'imp-text' }, r.summary) : null,
      r.expected || r.actual
        ? h('dl', { class: 'imp-ea' },
          ...(r.expected ? [h('dt', {}, 'Expected'), h('dd', {}, r.expected)] : []),
          ...(r.actual ? [h('dt', {}, 'Actual'), h('dd', {}, r.actual)] : []))
        : null,
      r.steps?.length ? h('ol', { class: 'imp-steps' }, ...r.steps.map((s) => h('li', {}, s))) : null,
      h('div', { class: 'imp-meta' },
        severity ? h('span', { class: 'imp-chip', title: r.severityReason ?? '' }, severity, icon('chevron', 12)) : null,
        r.type ? h('span', { class: 'imp-type' }, r.type) : null),
      h('div', { class: 'imp-orig' }, h('b', {}, 'Your note: '), p.draft ?? sent?.comment ?? ''),
      privacy,
      missing.length ? h('div', { class: 'imp-missing' }, `Your team needs ${missing.join(' and ')}: choose Edit to add ${missing.length > 1 ? 'them' : 'it'}.`) : null,
      h('div', { class: 'actions' }, h('span', { class: 'spacer' }),
        h('button', { class: 'btn sm ghost', 'data-action': 'improve-keep', onclick: () => this.decide(p, 'keep') }, sent ? 'Keep as is' : 'Keep mine'),
        sent ? null : h('button', { class: 'btn sm', 'data-action': 'improve-edit', onclick: () => this.decide(p, 'edit') }, 'Edit'),
        h('button', {
          class: 'btn sm primary', 'data-action': 'improve-use', disabled: missing.length > 0,
          title: sent ? `Rewrites ${records.join(' and ')} with this draft` : '',
          onclick: () => this.decide(p, 'use'),
        }, sent ? `Update ${records.join(' and ')}` : 'Use this')));
  }

  /** The ticket fields as a form: no model needed. */
  private reportForm(p: Pending, existing: Annotation | undefined): HTMLElement {
    const rules = this.improveSettings?.rules;
    const r: NoteReport = p.report ?? existing?.report ?? {};
    const set = (patch: Partial<NoteReport>) => { p.report = { ...(p.report ?? existing?.report ?? {}), ...patch }; };
    const required = new Set(rules?.required ?? []);
    const label = (text: string, key: string) => h('span', {}, text, required.has(key as never) ? h('i', { class: 'req', 'aria-hidden': 'true' }, ' *') : null);
    const area = (key: 'expected' | 'actual', text: string, placeholder: string) => {
      const el = h('textarea', {
        rows: 2, placeholder, 'data-report': key, 'aria-required': String(required.has(key)), value: r[key] ?? '',
        oninput: () => { set({ [key]: el.value }); this.refreshSubmit(p, existing); },
      });
      return h('label', { class: 'rf-row' }, label(text, key), el);
    };
    const title = h('input', { type: 'text', placeholder: 'Leave empty for the usual title', 'data-report': 'title', value: r.title ?? '', oninput: () => set({ title: title.value }) });
    const steps = h('textarea', {
      rows: 3, placeholder: 'One step per line', 'data-report': 'steps', value: (r.steps ?? []).join('\n'),
      oninput: () => { set({ steps: steps.value.split('\n') }); this.refreshSubmit(p, existing); },
    });
    const sev = h('select', {
      'data-report': 'severity',
      onchange: () => { set({ severity: sev.value || undefined, severityReason: undefined }); this.refreshSubmit(p, existing); },
    }, h('option', { value: '' }, '—'), ...(rules?.severities ?? []).map((s) => h('option', { value: s.name, selected: s.name === r.severity, title: s.definition }, s.name)));
    const type = h('select', { 'data-report': 'type', onchange: () => set({ type: type.value || undefined }) },
      h('option', { value: '' }, '—'), ...(rules?.types ?? []).map((t) => h('option', { value: t, selected: t === r.type }, t)));
    const sevHelp = rules?.severities.find((s) => s.name === r.severity)?.definition;
    return h('div', { class: 'report-form' },
      h('label', { class: 'rf-row' }, h('span', {}, 'Title'), title),
      area('expected', 'Expected', 'What should happen'),
      area('actual', 'Actual', 'What happens now'),
      h('label', { class: 'rf-row' }, label('Steps', 'steps'), steps),
      h('div', { class: 'rf-pair' },
        h('label', { class: 'nf-select' }, label('Severity', 'severity'), h('span', { class: 'select' }, sev, icon('chevron', 14))),
        h('label', { class: 'nf-select' }, h('span', {}, 'Type'), h('span', { class: 'select' }, type, icon('chevron', 14)))),
      sevHelp ? h('div', { class: 'rf-help' }, sevHelp) : null);
  }

  /** Enables the save button once the required sections are filled, without redrawing the form. */
  private refreshSubmit(p: Pending, existing: Annotation | undefined): void {
    const btn = this.ui.popover.querySelector<HTMLButtonElement>('[data-action="save-note"]');
    const missing = this.missing(p, existing);
    if (btn) btn.disabled = !(p.draft ?? existing?.comment ?? '').trim() || missing.length > 0;
    const hint = this.ui.popover.querySelector<HTMLElement>('.rf-missing');
    if (hint) { hint.textContent = missing.length ? `Your team needs ${missing.join(', ')}.` : ''; hint.hidden = missing.length === 0; }
  }

  /** A sent note's ticket fields, read-only. */
  private reportView(r: NoteReport): HTMLElement {
    return h('div', { class: 'imp-card view' },
      r.title ? h('div', { class: 'imp-title' }, r.title) : null,
      r.expected || r.actual
        ? h('dl', { class: 'imp-ea' },
          ...(r.expected ? [h('dt', {}, 'Expected'), h('dd', {}, r.expected)] : []),
          ...(r.actual ? [h('dt', {}, 'Actual'), h('dd', {}, r.actual)] : []))
        : null,
      r.steps?.length ? h('ol', { class: 'imp-steps' }, ...r.steps.map((s) => h('li', {}, s))) : null,
      severityLabel(r) ? h('div', { class: 'imp-meta' }, h('span', { class: 'imp-type', title: r.severityReason ?? '' }, severityLabel(r))) : null);
  }

  private renderPopover(): void {
    const pop = this.ui.popover;
    const p = this.pending;
    // Redraws keep focus and the caret in the comment box.
    const focused = this.shadow.activeElement;
    const caret = focused instanceof HTMLTextAreaElement && pop.contains(focused) && !focused.dataset.report ? focused.selectionStart : null;
    const focusedField = focused instanceof HTMLElement && pop.contains(focused) ? focused.dataset.field : undefined;
    const focusedReport = focused instanceof HTMLElement && pop.contains(focused) ? focused.dataset.report : undefined;
    clear(pop);
    if (!p) { pop.hidden = true; return; }
    if (p.team) { this.renderTeamCard(p, p.team); return; }
    const existing = p.editing ? this.store.get(p.editing) : undefined;
    const { title, sub } = describeTarget(p.target);
    const editable = !existing || isUnsent(existing);
    const links = existing ? Object.entries(filedLinks(existing)) : [];
    const shot = existing?.screenshot;
    const settings = this.improveSettings;
    const model = settings?.model ?? null;
    // A sent note can be improved too when its issue can be rewritten (Jira, Azure DevOps, GitHub, GitLab, Linear, ClickUp).
    const refile = !editable && existing && !existing.ask ? this.refilers(existing) : [];
    const imp = editable || refile.length ? p.improve : undefined;
    // Improve is offered whenever it could run: with a model, or with one to connect.
    const offerImprove = !!model || !!settings?.connect;
    const textarea = h('textarea', {
      placeholder: 'What should change?', 'aria-label': 'Comment', value: p.draft ?? existing?.comment ?? '', readonly: !editable,
      onkeydown: (e: KeyboardEvent) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && e.shiftKey) { e.preventDefault(); if (offerImprove) void this.improve(textarea.value); return; }
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void this.save(textarea.value); }
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.closePopover(); }
      },
    });
    const missing = editable ? this.missing(p, existing) : [];
    const submit = editable && !imp
      ? h('button', {
        class: 'btn sm primary', 'data-action': 'save-note', disabled: !textarea.value.trim() || missing.length > 0,
        onclick: () => void this.save(textarea.value),
      }, existing ? 'Save' : 'Add note')
      : null;
    textarea.addEventListener('input', () => {
      p.draft = textarea.value;
      if (submit) submit.disabled = !textarea.value.trim() || this.missing(p, existing).length > 0;
      if (improveBtn) improveBtn.disabled = !textarea.value.trim();
    });
    const isMac = isMacLike();
    // Improve and the ticket fields, under the comment.
    const showForm = editable && !imp && !!settings && (p.form || missing.length > 0 || (p.report === undefined && !!existing?.report && !emptyReport(existing.report)));
    const shortcut = isMac ? '⌘⇧↵' : 'Ctrl+Shift+Enter';
    const improveBtn = editable && !imp && offerImprove
      ? h('button', {
        class: 'btn sm ghost imp-btn', 'data-action': 'improve', disabled: !textarea.value.trim(),
        title: model ? `${model.privacy} (${shortcut})` : `Turn this note into a clear ticket with AI (${shortcut})`,
        onclick: () => void this.improve(textarea.value),
      }, icon('sparkle', 14), 'Improve')
      : refile.length && !imp && offerImprove
        ? h('button', {
          class: 'btn sm ghost imp-btn', 'data-action': 'improve',
          title: `Rewrite ${refile.map((x) => linkLabel(x.url)).join(' and ')} with AI: a clear title, Expected and Actual, steps and a severity. You check it first.`,
          onclick: () => void this.improve(existing!.comment),
        }, icon('sparkle', 14), 'Improve ticket')
        : null;
    const formBtn = editable && !imp && settings && !showForm
      ? h('button', { class: 'btn sm ghost', 'data-action': 'ticket-fields', onclick: () => { p.form = true; this.renderPopover(); this.ui.popover.querySelector<HTMLElement>('[data-report="expected"]')?.focus(); } }, 'Expected / Actual')
      : null;
    const improveRow = improveBtn || formBtn
      ? h('div', { class: 'imp-row' }, improveBtn, formBtn, h('span', { class: 'spacer' }),
        model && settings?.rules.improveEvery && !existing ? h('span', { class: 'imp-note' }, 'Every note gets a draft') : null)
      : null;
    const parts = [
      h('div', { class: 'head' },
        existing
          ? h('span', { class: `kind pinned ${pinState(existing)}`, 'aria-label': `Note ${this.store.all().findIndex((a) => a.id === existing.id) + 1}` },
            this.store.all().findIndex((a) => a.id === existing.id) + 1)
          : h('span', { class: 'kind' }, icon(KIND_ICON[p.target.kind], 15)),
        h('div', { class: 'titles' }, h('div', { class: 'title' }, title), h('div', { class: 'sub' }, sub)),
        existing && existing.status !== 'draft'
          ? h('div', { class: `status${existing.ask ? ' asking' : ''}` }, h('i', { class: `s-${existing.status}` }), statusLabel(existing, agentWho(this.handlers, existing)))
          : null,
        existing && !imp && !p.confirmDelete ? (() => { const t = this.teamFor(existing); return t ? this.quickCheck(t) : null; })() : null,
        existing && !imp && !p.confirmDelete ? this.noteMenu(p, existing, this.teamFor(existing)) : null,
      ),
      existing && primaryInfo(existing.target) && !this.anchorFor(existing) ? this.elsewhere(existing) : null,
      // While drafting or confirming, the card stands in for the comment box; the comment is kept.
      imp
        ? this.improveCard(p, imp, existing)
        : h('div', { class: 'compose' },
          textarea,
          editable ? h('span', { class: 'hint' }, h('span', { class: 'kbd' }, isMac ? '⌘↵' : 'Ctrl ↵'), 'to save') : null,
        ),
      imp ? null : improveRow,
      showForm ? this.reportForm(p, existing) : null,
      showForm ? h('div', { class: 'rf-missing', hidden: missing.length === 0 }, missing.length ? `Your team needs ${missing.join(', ')}.` : '') : null,
      !imp && !editable && existing?.report && !emptyReport(existing.report) ? this.reportView(existing.report) : null,
      editable && !imp ? this.fieldControls(existing) : null,
      // Added to or removed from the ⋯ menu; the first is large, later ones in a row under it.
      shot ? h('div', { class: 'shot' }, shotPreview(shot),
        existing?.moreScreenshots?.length
          ? h('div', { class: 'shot-more' }, ...existing.moreScreenshots.map((s, i) => shotPreview(s, i + 2)))
          : null) : null,
      links.length > 0
        ? h('div', { class: 'filed' }, 'Filed as ', ...links.map(([, url]) => h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, linkLabel(url))))
        : null,
      // Filed as a ticket the team works on (or picked from one): deployed, fixed, not fixed.
      existing && !p.confirmDelete ? (() => { const t = this.teamFor(existing); return t ? this.teamFlowBox(t) : null; })() : null,
      // The conversation since sending; handlers without follow-ups just show the latest reply.
      existing?.thread?.length
        ? this.threadBox(existing)
        : existing?.reply
          ? h('div', { class: 'reply-box' }, h('div', { class: 'reply-head' }, icon('sparkle', 12), 'Reply'), h('div', { class: 'reply' }, existing.reply))
          : null,
      existing?.ask ? this.askBox(existing, existing.ask, p) : null,
      existing && !existing.ask ? this.followUpBox(existing, p) : null,
      existing && p.confirmDelete ? this.confirmDeleteBox(existing, p) : null,
      // Delete is in the ⋯ menu; a click away or Escape closes the card.
      p.confirmDelete || imp ? null : this.noteActions([
        submit,
        // A saved note the agent hasn't had yet (e.g. filed to Jira, or picked from a teammate): send just this one.
        (() => {
          const agent = existing && !existing.flow ? this.siteAgent() : undefined;
          if (!agent || !isUnsent(existing!, agent)) return null;
          const sending = this.sending.has(agent.name);
          return h('button', {
            class: 'btn sm primary', type: 'button', 'data-action': 'send-note', 'data-handler': agent.name,
            disabled: sending || this.available.get(agent.name) === false,
            title: `Send this note to ${agent.label.replace(/^Send to /, '')}`,
            onclick: async () => {
              // An edited draft is saved first, so the agent gets what the card shows.
              if (editable && textarea.value.trim() && textarea.value.trim() !== existing!.comment) await this.save(textarea.value);
              await this.sendWith(agent, [existing!.id]);
            },
          }, sending ? h('span', { class: 'spinner' }) : icon(handlerIcon(agent), 13), sending ? 'Sending…' : agent.label);
        })(),
      ]),
    ];
    for (const n of parts) if (n) pop.append(n);
    pop.hidden = false;
    this.positionPopover();
    if (caret !== null && !imp) { textarea.focus(); textarea.setSelectionRange(caret, caret); }
    else if (focusedReport) pop.querySelector<HTMLElement>(`[data-report="${focusedReport}"]`)?.focus();
    else if (focusedField) pop.querySelector<HTMLElement>(`[data-field="${focusedField}"]`)?.focus();
    else if (imp?.state === 'ready') pop.querySelector<HTMLElement>(imp.draft?.question ? '.imp-opts .opt' : '[data-action="improve-use"]')?.focus();
    if (p.menu) this.focusMenu();
  }

  /** The note card's main actions (Save, Send to…), on the right; none when there's nothing to do. */
  private noteActions(main: Array<HTMLElement | null>): HTMLElement | null {
    const primary = main.filter((b): b is HTMLElement => !!b);
    return primary.length ? h('div', { class: 'actions' }, h('span', { class: 'spacer' }), ...primary) : null;
  }

  /** For each destination that can delete what it filed, the notes whose records would go with these. */
  private unfilePlan(ids: string[]): Array<{ hd: Handler; notes: Annotation[] }> {
    const notes = ids.map((id) => this.store.get(id)).filter((a): a is Annotation => !!a);
    return this.handlers
      .filter((hd) => hd.unfile)
      .map((hd) => ({ hd, notes: filedToDelete(notes, this.store.all(), hd.name) }))
      .filter((x) => x.notes.length > 0);
  }

  /** Deletes a note. A note filed somewhere that can delete it too (a Jira issue) asks first, in its popover. */
  private deleteNote(a: Annotation, el?: Element | null): void {
    if (this.unfilePlan([a.id]).length === 0) {
      this.store.remove([a.id]);
      if (this.pending?.editing === a.id) this.closePopover();
      // Filed together with other notes, or as a flow: the record stays for them.
      const kept = Object.values(filedLinks(a)).map(linkLabel);
      if (kept.length) this.toast(`Deleted the note. ${kept.join(', ')} stays: it ${a.flow ? 'holds the recorded flow' : 'holds other notes too'}.`);
      return;
    }
    if (this.pending?.editing !== a.id) this.openPopover({ target: a.target, anchor: el === undefined ? this.anchorFor(a) : el, editing: a.id });
    this.pending!.confirmDelete = true;
    this.renderPopover();
  }

  /** "Also delete SHOP-142 in Jira?" with Delete both, Keep issue and Cancel. */
  private confirmDeleteBox(a: Annotation, p: Pending): HTMLElement {
    const plan = this.unfilePlan([a.id]);
    const parts: UnfilePart[] = plan.map(({ hd, notes }) => ({
      where: hd.label.replace(/^Send to /, ''), records: notes.map((n) => linkLabel(filedLinks(n)[hd.name]!)), closes: !!hd.unfileCloses,
    }));
    const records = parts.flatMap((x) => x.records);
    const where = [...new Set(parts.map((x) => x.where))].join(' and ');
    const words = unfileWords(parts);
    const both = h('button', {
      class: 'btn sm danger-solid', disabled: !!p.deleting,
      onclick: () => void this.deleteWithRecords(a.id),
    }, icon('trash', 14), p.deleting ? 'Deleting…' : words.both);
    queueMicrotask(() => { if (!p.deleting) both.focus(); });
    return h('div', { class: 'confirm-box', role: 'alertdialog', 'aria-label': 'Delete note' },
      h('div', { class: 'confirm-text' },
        h('strong', {}, words.question),
        words.detail),
      h('div', { class: 'actions' },
        both,
        h('button', {
          class: 'btn sm ghost', disabled: !!p.deleting,
          onclick: () => { this.store.remove([a.id]); this.closePopover(); this.toast(`Deleted the note. ${records.join(', ')} stays in ${where}.`); },
        }, words.keep),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn sm ghost', disabled: !!p.deleting, onclick: () => { p.confirmDelete = false; this.renderPopover(); } }, 'Cancel'),
      ));
  }

  /** Deletes the note's records, then the note. If a record can't be deleted, the note stays so nothing is lost. */
  private async deleteWithRecords(id: string): Promise<void> {
    const p = this.pending;
    if (!p || p.editing !== id || p.deleting) return;
    p.deleting = true;
    this.renderPopover();
    const messages: string[] = [];
    let failed = false;
    for (const { hd, notes } of this.unfilePlan([id])) {
      try {
        const r = await hd.unfile!(notes, { toMarkdown });
        if (r.message) messages.push(r.message);
        if (!r.ok || (r.results ?? []).some((x) => !x.ok)) failed = true;
      } catch (err) {
        failed = true;
        messages.push(`${hd.label.replace(/^Send to /, '')}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (this.pending === p) p.deleting = false;
    if (failed) {
      this.toast(`${messages.join(' ')} The note was kept.`, true);
      if (this.pending === p) this.renderPopover();
      return;
    }
    this.store.remove([id]);
    if (this.pending === p) this.closePopover();
    this.toast(messages.join(' ') || 'Deleted.');
  }

  /** Every follow-up and reply, oldest first, scrolled to the newest. */
  private threadBox(a: Annotation): HTMLElement {
    const list = h('div', { class: 'thread', role: 'log', 'aria-label': 'Conversation' },
      ...(a.thread ?? []).map((m) => h('div', { class: `msg ${m.from}` },
        h('div', { class: 'msg-who' }, m.from === 'agent' ? icon('sparkle', 11) : null, m.from === 'agent' ? agentWho(this.handlers, a) : 'You'),
        h('div', { class: 'msg-text' }, m.text))));
    requestAnimationFrame(() => { list.scrollTop = list.scrollHeight; });
    return list;
  }

  /** "Add a follow-up" on a note sent to a destination that takes them (Claude Code). As many as wanted. */
  private followUpBox(a: Annotation, p: Pending): HTMLElement | null {
    const hd = this.handlers.find((x) => x.followUp && a.sentTo?.includes(x.name));
    if (!hd) return null;
    const input = h('input', {
      type: 'text', placeholder: a.status === 'resolved' || a.status === 'dismissed' ? 'Not quite? Add a follow-up' : 'Add a follow-up',
      'aria-label': 'Follow-up', 'data-field': 'followup', value: p.followUp ?? '',
      onkeydown: (e: KeyboardEvent) => {
        if (e.key === 'Enter' && input.value.trim()) { e.preventDefault(); void this.sendFollowUp(a, hd, input.value.trim()); }
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.closePopover(); }
      },
    });
    const go = h('button', { class: 'btn sm primary', 'data-action': 'follow-up', disabled: !input.value.trim(), onclick: () => void this.sendFollowUp(a, hd, input.value.trim()) }, 'Send');
    input.addEventListener('input', () => { p.followUp = input.value; go.disabled = !input.value.trim(); });
    return h('div', { class: 'ask-input followup' }, input, go);
  }

  private async sendFollowUp(a: Annotation, hd: Handler, text: string): Promise<void> {
    try {
      const u = await hd.followUp!(a.id, text);
      if (this.pending?.editing === a.id) this.pending.followUp = undefined;
      this.applyUpdate(u);
      this.toast(`Follow-up sent to ${hd.label.replace(/^Send to /, '')}.`);
    } catch (err) {
      this.toast(err instanceof Error ? err.message : String(err), true);
    }
  }

  /** The agent's question, or its request to use a tool, with the controls to answer. */
  /** Says where a note is when its element isn't on this page, with a link there if it's another page. */
  private elsewhere(a: Annotation): HTMLElement | null {
    let url: URL;
    try { url = new URL(a.page.url); } catch { return null; }
    if (url.origin !== location.origin && !this.linked.has(url.origin)) return null;
    const there = url.pathname + (a.page.hashRoute ?? '');
    return this.here(a)
      ? h('div', { class: 'elsewhere' }, 'Its element isn\'t showing on the page right now.')
      : h('div', { class: 'elsewhere' }, 'This note is on ', h('a', { href: location.origin + there }, there));
  }

  private askBox(a: Annotation, ask: PendingAsk, p: Pending): HTMLElement {
    const who = agentWho(this.handlers, a);
    const box = h('div', { class: `ask-box ${ask.kind}`, role: 'group', 'aria-label': ask.kind === 'permission' ? `${who} asks for permission` : `${who} asks` },
      h('div', { class: 'reply-head' }, icon(ask.kind === 'permission' ? 'alert' : 'sparkle', 12), ask.kind === 'permission' ? `${who} needs your OK` : `${who} asks`),
      h('div', { class: 'ask-text' }, ask.text),
      ask.detail ? h('pre', { class: 'ask-detail' }, ask.detail) : null);
    if (ask.kind === 'permission') {
      box.append(h('div', { class: 'ask-actions' },
        h('span', { class: 'ask-hint' }, 'Or answer in the terminal'),
        h('button', { class: 'btn sm', 'data-action': 'deny', onclick: () => void this.answerAsk(a, { askId: ask.id, behavior: 'deny' }) }, 'Deny'),
        h('button', { class: 'btn sm primary', 'data-action': 'allow', onclick: () => void this.answerAsk(a, { askId: ask.id, behavior: 'allow' }) }, 'Allow')));
      return box;
    }
    if (ask.options?.length) {
      box.append(h('div', { class: 'ask-options' }, ...ask.options.map((o) =>
        h('button', { class: 'btn sm', 'data-action': 'pick', onclick: () => void this.answerAsk(a, { askId: ask.id, text: o }) }, o))));
    }
    const input = h('input', {
      type: 'text', placeholder: ask.options?.length ? 'Or type an answer' : 'Your answer', 'aria-label': 'Answer', 'data-field': 'ask-answer', value: p.answer ?? '',
      onkeydown: (e: KeyboardEvent) => {
        if (e.key === 'Enter' && input.value.trim()) { e.preventDefault(); void this.answerAsk(a, { askId: ask.id, text: input.value.trim() }); }
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.closePopover(); }
      },
    });
    const reply = h('button', { class: 'btn sm primary', 'data-action': 'answer', disabled: !input.value.trim(), onclick: () => void this.answerAsk(a, { askId: ask.id, text: input.value.trim() }) }, 'Reply');
    input.addEventListener('input', () => { p.answer = input.value; reply.disabled = !input.value.trim(); });
    box.append(h('div', { class: 'ask-input' }, input, reply));
    return box;
  }

  private async answerAsk(a: Annotation, answer: AskAnswer): Promise<void> {
    const hd = this.handlers.find((x) => x.answer && a.sentTo?.includes(x.name));
    if (!hd) { this.toast('This note can\'t be answered from here.', true); return; }
    try {
      await hd.answer!(a.id, answer);
      if (this.pending?.editing === a.id) this.pending.answer = undefined;
      this.store.update(a.id, { ask: undefined });
      const who = agentWho(this.handlers, a);
      this.toast(answer.behavior === 'deny' ? `Denied. ${who} will try another way.` : answer.behavior === 'allow' ? 'Allowed.' : `Answer sent to ${who === 'The agent' ? 'the agent' : who}.`);
    } catch (err) {
      this.toast(err instanceof Error ? err.message : String(err), true);
      // The question may be gone (answered in the terminal): pick up the bridge's current state.
      hd.sync?.([a.id]).then((us) => us.forEach((u) => this.applyUpdate(u))).catch(() => {});
    }
  }

  /**
   * A teammate's note: what they wrote, where the issue stands, and a link to it. Pick or Release
   * when the host can; on trackers with the flow (a `stage`), the flow's buttons (teamFlowBox).
   */
  private renderTeamCard(p: Pending, t: TeamNote): void {
    const pop = this.ui.popover;
    const { title, sub } = describeTarget(p.target);
    const close = h('button', { class: 'btn sm ghost', onclick: () => this.closePopover() }, 'Close');
    const can = !!this.options.teamAction && !t.done && t.stage !== 'done';
    const assignee = !!t.yours?.assignee;
    const busy = this.teamBusy === t.key;
    // Free to pick: nobody has it. Release: it's the user's, until it's deployed. Others' picks never show here (the tracker hides them).
    // Release and the flow's moves are in the ⋯ menu.
    const pickOrRelease = can && t.assignee === null ? this.teamButton(t, 'pick', 'Pick', `Assign ${t.key} to you. Its status stays; sending it to your coding agent starts it.`, true) : null;
    const who = t.assignee === null ? 'Nobody has picked it yet' : assignee ? 'Picked by you' : null;
    // Picked by the user: hand it to their coding agent, as one of their own notes.
    const mine = assignee && !t.done && t.stage !== 'review' && t.stage !== 'done';
    const agents = mine ? this.enabledHandlers().filter((hd) => hd.twoWay) : [];
    const sends = agents.map((hd) => h('button', {
      class: 'btn sm primary', type: 'button', 'data-action': 'team-send', 'data-handler': hd.name,
      disabled: busy || this.available.get(hd.name) === false,
      title: `Send ${t.key} to ${hd.label.replace(/^Send to /, '')} to fix${t.stage === 'todo' ? ', and move it to In Progress' : ''}. It becomes one of your notes.`,
      onclick: () => void this.sendTeamNote(t, hd),
    }, icon(handlerIcon(hd), 13), hd.label));
    const flow = this.teamFlowBox(t);
    const reopening = this.teamReopen?.key === t.key;
    const primaryLink = !(t.assignee === null && can) && !sends.length && !flow;
    pop.append(
      h('div', { class: 'head' },
        h('span', { class: 'kind team' }, icon(KIND_ICON[p.target.kind], 15)),
        h('div', { class: 'titles' }, h('div', { class: 'title' }, title), h('div', { class: 'sub' }, sub)),
        h('div', { class: 'status' }, h('i', { class: t.done || t.stage === 'done' ? 's-resolved' : t.stage === 'progress' ? 's-acknowledged' : 's-pending' }), t.status),
        this.quickCheck(t),
        this.noteMenu(p, undefined, t)),
      h('div', { class: 'team-comment' }, t.annotation.comment),
      h('div', { class: 'team-lines' },
        h('span', {}, h('b', {}, t.key), t.yours?.reporter ? ' · filed by you' : ' · filed by your team'),
        ...(who ? [h('span', { class: 'team-who' }, who)] : []),
        ...t.lines.map((l) => h('span', {}, l))),
      ...(flow ? [flow] : []),
      ...(reopening ? [] : [
        h('div', { class: 'actions' },
          h('span', { class: 'spacer' }), close,
          h('a', { class: `btn sm ${primaryLink ? 'primary' : ''}`, href: t.url, target: '_blank', rel: 'noopener noreferrer', 'data-action': 'open-issue' }, `Open ${t.key}`),
          pickOrRelease),
        ...(sends.length ? [h('div', { class: 'actions team-send' }, h('span', { class: 'spacer' }), ...sends)] : []),
        ...(mine && !sends.length ? [h('p', { class: 'team-hint', 'data-hint': 'no-agent' }, NO_AGENT)] : []),
      ]),
    );
    pop.hidden = false;
    this.positionPopover();
    if (p.menu) this.focusMenu();
    else (pop.querySelector<HTMLElement>('textarea.team-reason') ?? close).focus();
  }

  /**
   * The ⋯ menu in a note card's header: Change status for a note filed as a ticket the team
   * works on (Jira, Azure DevOps), and Update / Remove screenshot for the user's own notes. A
   * sent note's screenshot changes on its record too, where the destination can do that.
   * Null when there's nothing in it.
   */
  private noteMenu(p: Pending, a: Annotation | undefined, t: TeamNote | undefined): HTMLElement | null {
    const status = !!t && !!this.options.teamStatuses && !!this.options.teamSetStatus;
    const shots = a ? screenshotsOf(a).length : 0;
    const retake = !!a && !!this.options.enrich;
    const remove = shots > 0;
    const flow = t ? this.flowItems(t, !a) : [];
    const del = !!a;
    if (!status && !retake && !remove && !flow.length && !del) return null;
    const m = p.menu;
    const button = h('button', {
      class: `btn icon sm more${m ? ' on' : ''}`, type: 'button', 'data-action': 'note-menu',
      'aria-label': 'More actions', 'aria-haspopup': 'menu', 'aria-expanded': String(!!m), title: 'More actions',
      onclick: () => { p.menu = m ? undefined : { view: 'main' }; this.renderPopover(); if (!p.menu) button.focus(); },
    }, icon('more', 16));
    const wrap = h('div', { class: 'menu-wrap' }, button);
    if (!m) return wrap;
    const busy = !!m.busy || (!!t && this.teamBusy === t.key);
    const item = (action: string, glyph: SVGSVGElement | HTMLElement, label: string, run: () => void, extra: { danger?: boolean; next?: boolean; on?: boolean; disabled?: boolean; tip?: string } = {}) =>
      h('button', {
        class: `mi${extra.danger ? ' danger' : ''}${extra.on ? ' on' : ''}`, type: 'button', role: 'menuitem', 'data-action': action,
        disabled: busy || !!extra.disabled, onclick: run, ...(extra.tip ? { title: extra.tip } : {}),
      }, glyph, h('span', { class: 'mi-label' }, label), extra.next ? icon('chevron', 13) : null);
    let menu: HTMLElement;
    if (m.view === 'main') {
      const taking = m.busy === 'add-screenshot';
      const removing = m.busy === 'remove-screenshot';
      const full = shots >= MAX_SCREENSHOTS;
      const working = (act: TeamAction) => m.busy === `team-${act}`;
      menu = h('div', { class: 'note-menu', role: 'menu', 'aria-label': 'Note actions' },
        ...flow.map((f) => item(`team-${f.act}`, working(f.act) ? h('span', { class: 'spinner' }) : icon(f.icon, 14), working(f.act) ? TEAM_BUSY[f.act] : f.label,
          () => this.menuTeamAction(p, t!, f.act), { tip: f.tip, on: working(f.act), danger: f.act === 'reopen' })),
        flow.length && (status || retake || remove) ? h('div', { class: 'mi-sep', role: 'separator' }) : null,
        status ? item('change-status', icon('tracker', 14), `Change status of ${t!.key}`, () => this.openStatusMenu(p, t!), { next: true }) : null,
        retake ? item('new-screenshot', taking ? h('span', { class: 'spinner' }) : icon('camera', 14),
          taking ? 'Taking a screenshot…' : full ? `New screenshot (${MAX_SCREENSHOTS} max)` : `New screenshot${shots ? ` (${shots + 1} of ${MAX_SCREENSHOTS})` : ''}`,
          () => void this.reshoot(p, a!, 'add'),
          { disabled: full, tip: full ? `A note keeps ${MAX_SCREENSHOTS} screenshots at most. Remove them to start again.` : 'Take a screenshot of the page as it is now and add it to the note' }) : null,
        remove ? item('remove-screenshot', removing ? h('span', { class: 'spinner' }) : icon('trash', 14), removing ? 'Removing…' : shots > 1 ? `Remove ${shots} screenshots` : 'Remove screenshot',
          () => void this.reshoot(p, a!, 'remove'), { danger: true }) : null,
        retake || remove ? this.reshootNote(a!) : null,
        del ? h('div', { class: 'mi-sep', role: 'separator' }) : null,
        del ? item('delete-note', icon('trash', 14), 'Delete note', () => { p.menu = undefined; this.deleteNote(a!); }, { danger: true }) : null,
      );
    } else {
      const list = m.list;
      menu = h('div', { class: 'note-menu', role: 'menu', 'aria-label': `Status of ${t!.key}` },
        h('button', {
          class: 'mi back', type: 'button', role: 'menuitem', 'data-action': 'menu-back', disabled: busy,
          onclick: () => { p.menu = { view: 'main' }; this.renderPopover(); },
        }, icon('back', 13), h('span', { class: 'mi-label' }, `Status of ${t!.key}`)),
        !list
          ? h('div', { class: 'mi-note', role: 'status' }, h('span', { class: 'spinner' }), `Asking ${t!.source === 'azure-devops' ? 'Azure DevOps' : 'Jira'}…`)
          : !list.ok
            ? h('div', { class: 'mi-note err', role: 'alert' }, list.message)
            : h('div', { class: 'mi-group' },
              h('div', { class: 'mi-note' }, 'Now: ', h('b', {}, list.current || t!.status)),
              ...(list.options.length
                ? byStage(list.options).map((o) => item('set-status', m.busy === o.id ? h('span', { class: 'spinner' }) : h('i', { class: `dot st-${o.stage ?? 'other'}` }), o.name,
                  () => void this.setTicketStatus(p, t!, o.id, o.name), { on: m.busy === o.id }))
                : [h('div', { class: 'mi-note' }, `${t!.key}'s workflow has no other status to move to from here.`)])),
      );
    }
    menu.addEventListener('keydown', (e: KeyboardEvent) => {
      const items = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')];
      const at = items.indexOf(this.shadow.activeElement as HTMLButtonElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        items[(at + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
      } else if (e.key === 'Escape' || (e.key === 'ArrowLeft' && m.view === 'status')) {
        e.preventDefault(); e.stopPropagation();
        if (m.busy) return;
        p.menu = e.key === 'Escape' ? undefined : { view: 'main' };
        this.renderPopover();
        if (!p.menu) this.ui.popover.querySelector<HTMLElement>('[data-action="note-menu"]')?.focus();
      } else if (e.key === 'ArrowRight' && (this.shadow.activeElement as HTMLElement | null)?.dataset.action === 'change-status') {
        e.preventDefault(); this.openStatusMenu(p, t!);
      }
    });
    wrap.append(menu);
    // A click elsewhere in the card closes the menu, unless it's busy.
    queueMicrotask(() => {
      const pop = this.ui.popover;
      const away = (e: Event) => {
        if (!wrap.isConnected) { pop.removeEventListener('pointerdown', away, true); return; }
        if (wrap.contains(e.target as Node) || p.menu?.busy) return;
        pop.removeEventListener('pointerdown', away, true);
        p.menu = undefined;
        menu.remove();
        button.classList.remove('on');
        button.setAttribute('aria-expanded', 'false');
      };
      pop.addEventListener('pointerdown', away, true);
    });
    return wrap;
  }

  /**
   * The tester/developer flow's moves for a ticket, as menu items: the assignee marks it deployed
   * (or releases it, on its team card); the reporter says whether it's fixed. None when it's done.
   */
  private flowItems(t: TeamNote, card: boolean): Array<{ act: TeamAction; label: string; tip: string; icon: IconName }> {
    if (!this.options.teamAction || t.done || t.stage === 'done') return [];
    const assignee = !!t.yours?.assignee;
    const reporter = !!t.yours?.reporter;
    const review = t.stage === 'review';
    const out: Array<{ act: TeamAction; label: string; tip: string; icon: IconName }> = [];
    if (assignee && t.stage && !review) {
      out.push({ act: 'review', label: 'Mark deployed', icon: 'send', tip: `The fix is on ${this.envName()}: move ${t.key} to review, so ${t.reporter?.name ?? 'its reporter'} can check it.` });
    }
    if (reporter && t.stage) {
      if (review) {
        out.push({ act: 'resolve', label: 'Fixed', icon: 'check', tip: `It works now: close ${t.key}.` });
        out.push({ act: 'reopen', label: 'Not fixed…', icon: 'alert', tip: `Send ${t.key} back to ${t.assignee?.name ?? 'its assignee'} with what's still wrong.` });
      } else {
        out.push({ act: 'resolve', label: 'Resolve', icon: 'check', tip: `It's fixed already: close ${t.key} without waiting for review.` });
      }
    }
    if (card && assignee && !review) out.push({ act: 'release', label: 'Release', icon: 'unlink', tip: `Unassign ${t.key} so anyone on the team can pick it.` });
    return out;
  }

  /** A flow move from the ⋯ menu: it stays open, working, until the tracker answers. Not fixed asks why on the card. */
  private menuTeamAction(p: Pending, t: TeamNote, act: TeamAction): void {
    if (act === 'reopen') { p.menu = undefined; this.askWhyNotFixed(t); return; }
    if (!p.menu || p.menu.busy || this.teamBusy) return;
    p.menu.busy = `team-${act}`;
    void this.runTeamAction(t, act).finally(() => {
      if (this.pending === p) { p.menu = undefined; this.render(); }
    });
  }

  /**
   * The check beside ⋯: one click to move the ticket on. Empty while it's being fixed, half filled
   * once it's deployed (in review), filled when done. The assignee's click marks it deployed; the
   * reporter's resolves it. Someone who is both marks it deployed first, then resolved.
   */
  private quickCheck(t: TeamNote): HTMLElement | null {
    if (!this.options.teamAction || !t.stage || (!t.yours?.assignee && !t.yours?.reporter)) return null;
    const done = t.done || t.stage === 'done';
    const review = t.stage === 'review';
    const act: TeamAction | null = done ? null
      : t.yours?.assignee && !review ? 'review'
        : t.yours?.reporter ? 'resolve'
          : null;
    const busy = this.teamBusy === t.key;
    const fill = done ? 'full' : review ? 'half' : 'empty';
    const label = done ? `${t.key} is done`
      : act === 'review' ? `Mark deployed: move ${t.key} to review${t.yours?.reporter ? ', then check it here' : `, so ${t.reporter?.name ?? 'its reporter'} can check it`}`
        : act === 'resolve' ? (review ? `Mark resolved: the fix works, move ${t.key} to Done` : `Mark resolved: it's fixed already, move ${t.key} to Done without review`)
          : `${t.key} is deployed. Waiting for ${t.reporter?.name ?? 'its reporter'} to check it`;
    return h('button', {
      class: `btn icon sm quick-check ${fill}`, type: 'button', 'data-action': 'quick-check', 'data-fill': fill,
      'aria-label': label, title: label, disabled: !act || !!this.teamBusy,
      onclick: () => { if (act) void this.runTeamAction(t, act); },
    }, busy ? h('span', { class: 'spinner' }) : h('span', { class: 'qc' }, icon('check', 11)));
  }

  /** Under the screenshot items: where else the change goes, or that it stays in this browser. */
  private reshootNote(a: Annotation): HTMLElement | null {
    if (isUnsent(a)) return null;
    const records = this.reshooters(a).map((x) => linkLabel(x.url));
    const other = Object.entries(filedLinks(a)).filter(([name]) => !this.reshooters(a).some((x) => x.hd.name === name)).map(([, url]) => linkLabel(url));
    const text = records.length
      ? `${records.join(' and ')} ${records.length > 1 ? 'get' : 'gets'} the change too.${other.length ? ` ${other.join(' and ')} keeps what it has.` : ''}`
      : other.length ? `${other.join(' and ')} keeps the screenshots it has: only this note changes.` : null;
    return text ? h('div', { class: 'mi-note small' }, text) : null;
  }

  /** Focuses the open menu's working item, else its first. */
  private focusMenu(): void {
    const menu = this.ui.popover.querySelector<HTMLElement>('.note-menu');
    if (!menu || menu.contains(this.shadow.activeElement)) return;
    (menu.querySelector<HTMLElement>('.mi.on') ?? menu.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)'))?.focus();
  }

  /** Change status: shows the ticket's statuses, asked of the tracker now. */
  private openStatusMenu(p: Pending, t: TeamNote): void {
    p.menu = { view: 'status' };
    this.renderPopover();
    const ask = this.options.teamStatuses!(t).catch((err: unknown): TeamStatusList => ({ ok: false, message: err instanceof Error ? err.message : String(err) }));
    void ask.then((list) => {
      if (this.pending !== p || p.menu?.view !== 'status' || p.menu.list) return;
      p.menu.list = list;
      this.renderPopover();
    });
  }

  private async setTicketStatus(p: Pending, t: TeamNote, to: string, name: string): Promise<void> {
    if (!p.menu || p.menu.busy) return;
    p.menu.busy = to;
    this.renderPopover();
    let r: TeamActionResult;
    try { r = await this.options.teamSetStatus!(t, to); } catch (err) { r = { ok: false, message: err instanceof Error ? err.message : String(err) }; }
    if (this.pending === p) {
      // Done: the menu closes. Failed: it stays, to try another.
      if (r.ok) p.menu = undefined; else if (p.menu) p.menu.busy = undefined;
      this.render();
    }
    this.toast(r.message || (r.ok ? `${t.key} is ${name} now.` : `Couldn't move ${t.key}.`), !r.ok);
  }

  /** Destinations that can swap the screenshot on what a note was filed as, when the note is alone there. */
  private reshooters(a: Annotation): Array<{ hd: Handler; url: string }> {
    if (a.flow) return [];
    const links = filedLinks(a);
    return this.handlers
      .filter((hd) => hd.reshoot && links[hd.name])
      .filter((hd) => !this.store.all().some((o) => o.id !== a.id && filedLinks(o)[hd.name] === links[hd.name]))
      .map((hd) => ({ hd, url: links[hd.name]! }));
  }

  /**
   * New screenshot takes one of the note's element as the page is now and adds it (5 at most);
   * Remove drops them all. A sent note's records get the change too, where the destination can make it.
   */
  private async reshoot(p: Pending, a: Annotation, how: 'add' | 'remove'): Promise<void> {
    if (!p.menu || p.menu.busy) return;
    if (how === 'add' && screenshotsOf(a).length >= MAX_SCREENSHOTS) return;
    p.menu.busy = `${how}-screenshot`;
    this.renderPopover();
    let shot: Annotation['screenshot'];
    if (how === 'add') {
      const fresh = await this.enrichNew(p, a);
      if (!fresh.screenshot || fresh.screenshot === a.screenshot) {
        if (this.pending === p && p.menu) { p.menu.busy = undefined; this.renderPopover(); }
        this.toast('Couldn\'t take a new screenshot of this page.', true);
        return;
      }
      shot = fresh.screenshot;
    }
    const now = this.store.get(a.id) ?? a;
    // The first screenshot stays first; later ones follow it, oldest first.
    const change: Pick<Annotation, 'screenshot' | 'moreScreenshots'> = how === 'remove' ? { screenshot: undefined, moreScreenshots: undefined }
      : now.screenshot ? { screenshot: now.screenshot, moreScreenshots: [...(now.moreScreenshots ?? []), shot!] }
        : { screenshot: shot, moreScreenshots: now.moreScreenshots };
    const next: Annotation = { ...now, ...change };
    const targets = this.reshooters(now);
    const done: string[] = [];
    const errors: string[] = [];
    for (const { hd, url } of targets) {
      try {
        const r = await hd.reshoot!(next, { toMarkdown });
        if (r.ok) done.push(linkLabel(url)); else errors.push(r.message ?? `Couldn't change the screenshot on ${linkLabel(url)}.`);
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
      }
    }
    // The note always changes; a record that couldn't is named, so the two can be told apart.
    this.store.update(a.id, change); // undefined is dropped when saved as JSON
    if (this.pending === p) { p.menu = undefined; this.render(); }
    const count = screenshotsOf(now).length;
    const what = how === 'add' ? 'Added a screenshot' : count > 1 ? `Removed ${count} screenshots` : 'Removed the screenshot';
    const where = done.length ? ` here and ${how === 'add' ? 'to' : 'from'} ${done.join(' and ')}` : '';
    if (errors.length) this.toast(`${what}${where || ' on the note'}. ${errors.join(' ')}`, true);
    else this.toast(`${what}${where}.`);
  }

  private teamButton(t: TeamNote, act: TeamAction, label: string, tip: string, primary = false): HTMLElement {
    return h('button', {
      class: `btn sm${primary ? ' primary' : ''}`, type: 'button', 'data-action': `team-${act}`, disabled: !!this.teamBusy, title: tip,
      onclick: () => act === 'reopen' ? this.askWhyNotFixed(t) : void this.runTeamAction(t, act),
    }, this.teamBusy === t.key && this.teamBusyAct === act ? TEAM_BUSY[act] : label);
  }

  /**
   * The tester/developer flow for a ticket, on its team card or on the user's own note filed as it
   * (a tester's note, or a developer's picked copy): the assignee marks it deployed, and the
   * reporter says whether it's fixed, with a reason when it isn't. Null when there's nothing to do.
   */
  private teamFlowBox(t: TeamNote): HTMLElement | null {
    if (!this.options.teamAction || t.done || !t.stage || t.stage === 'done') return null;
    const reporter = !!t.yours?.reporter;
    const review = t.stage === 'review';
    const reopen = this.teamReopen?.key === t.key ? this.teamReopen : null;
    if (reopen && reporter) {
      const reason = h('textarea', {
        class: 'team-reason', rows: 3, placeholder: 'What is still wrong?', 'aria-label': `Why ${t.key} isn't fixed`,
        oninput: (e: Event) => { reopen.text = (e.target as HTMLTextAreaElement).value; },
      }) as HTMLTextAreaElement;
      reason.value = reopen.text;
      const working = !!this.teamBusy || !!reopen.capturing;
      // A screenshot of the page now shows what's still wrong: on unless the reporter turns it off.
      const shot = this.options.enrich
        ? h('label', { class: 'team-shot' },
          h('input', {
            type: 'checkbox', checked: reopen.shot, disabled: working, 'data-field': 'reopen-shot',
            onchange: (e: Event) => { reopen.shot = (e.target as HTMLInputElement).checked; },
          }),
          `Add a screenshot of the page now`)
        : null;
      return h('div', { class: 'team-flow', 'data-key': t.key },
        reason,
        shot,
        h('div', { class: 'actions' }, h('span', { class: 'spacer' }),
          h('button', { class: 'btn sm ghost', type: 'button', disabled: working, onclick: () => { this.teamReopen = null; this.render(); } }, 'Cancel'),
          h('button', {
            class: 'btn sm primary', type: 'button', 'data-action': 'team-reopen-send', disabled: working,
            onclick: () => { if (!reopen.text.trim()) { reason.focus(); return; } void this.sendBack(t, reopen); },
          }, reopen.capturing ? 'Taking a screenshot…' : this.teamBusy === t.key ? TEAM_BUSY.reopen : 'Send back')));
    }
    // Its moves are in the ⋯ menu; the card only says where it is.
    const hint = review
      ? reporter ? `${t.key} is deployed: check the fix here, then say if it's fixed from the ⋯ menu.` : `${t.key} is deployed. Waiting for ${t.reporter?.name ?? 'its reporter'} to check it.`
      : null;
    if (!hint) return null;
    return h('div', { class: 'team-flow', 'data-key': t.key }, h('p', { class: 'team-hint', 'data-hint': 'review' }, hint));
  }

  /** The ticket the user's own note was filed as, or picked from, when the tracker lists it. */
  private teamFor(a: Annotation): TeamNote | undefined {
    return this.team.find((t) => t.annotation.id === a.id);
  }

  /** "staging", or "the site", for the Mark deployed tip. */
  private envName(): string {
    return this.options.badge ?? 'the site';
  }

  /** The reporter says it isn't fixed: the card asks why before sending it back. */
  private askWhyNotFixed(t: TeamNote): void {
    this.teamReopen = { key: t.key, text: '', shot: !!this.options.enrich };
    this.render();
  }

  /**
   * Sends a teammate's issue the user picked to a coding agent. It's copied in as the user's own
   * note (same ID, so its team pin gives way to a numbered one), linked to the issue so it isn't
   * filed again, and marked picked so deleting the copy never deletes the teammate's issue.
   */
  private async sendTeamNote(t: TeamNote, hd: Handler): Promise<void> {
    if (!this.store.get(t.annotation.id)) {
      const { ask: _ask, reply: _reply, thread: _thread, ...base } = t.annotation;
      this.store.add({
        ...base, status: 'draft', sentTo: [],
        extensions: {
          ...base.extensions,
          links: { ...(t.source ? { [t.source]: t.url } : {}) },
          picked: t.key, ...(t.source ? { pickedFrom: t.source } : {}),
        },
      });
    }
    const note = this.store.get(t.annotation.id)!;
    // Sent to fix: the issue is In Progress now. Only a failure is worth a word; the send says the rest.
    if (t.stage === 'todo' && this.options.teamAction) {
      void this.options.teamAction(t, 'start').then((r) => { if (!r.ok) this.toast(r.message, true); }).catch(() => {});
    }
    this.openPopover({ target: note.target, anchor: this.anchorFor(note), editing: note.id });
    await this.sendWith(hd, [note.id]);
  }

  /** Not fixed: takes the screenshot of the page now when it's ticked, then sends the reason and it. */
  private async sendBack(t: TeamNote, reopen: NonNullable<Toolbar['teamReopen']>): Promise<void> {
    if (this.teamBusy || reopen.capturing) return;
    let screenshot: string | undefined;
    const p = this.pending;
    if (reopen.shot && p && this.options.enrich) {
      reopen.capturing = true;
      this.render();
      try {
        // The callout on the screenshot says what's wrong, as the comment does.
        const base = (p.editing ? this.store.get(p.editing) : undefined) ?? t.annotation;
        screenshot = (await this.enrichNew(p, { ...base, comment: `Not fixed: ${reopen.text.trim()}` })).screenshot?.dataUrl;
      } finally {
        reopen.capturing = false;
      }
      if (!screenshot) this.toast('Couldn\'t take a screenshot: sending the reason without it.', true);
    }
    await this.runTeamAction(t, 'reopen', { reason: reopen.text, ...(screenshot ? { screenshot } : {}) });
  }

  private async runTeamAction(t: TeamNote, act: TeamAction, opts?: { reason?: string; screenshot?: string }): Promise<void> {
    if (!this.options.teamAction || this.teamBusy) return;
    this.teamBusy = t.key;
    this.teamBusyAct = act;
    this.render();
    try {
      const r = await this.options.teamAction(t, act, opts);
      if (r.ok && act === 'reopen') this.teamReopen = null;
      this.toast(r.message, !r.ok);
    } catch (err) {
      this.toast(err instanceof Error ? err.message : String(err), true);
    } finally {
      this.teamBusy = null;
      this.teamBusyAct = null;
      this.render();
    }
  }

  private positionPopover(): void {
    const p = this.pending;
    if (!p) return;
    const pop = this.ui.popover;
    const words = this.textRangeOf(p.team ? `t:${p.team.annotation.id}` : p.editing ?? '', p.target, p.anchor)?.getBoundingClientRect();
    const r = words ?? (p.anchor?.isConnected ? p.anchor.getBoundingClientRect() : p.target.kind === 'area' ? p.target.rect : null);
    const w = pop.offsetWidth || 300, ht = pop.offsetHeight || 180;
    if (p.docked) {
      // Where the question alert was: the right side, clear of the toolbar in that corner.
      const gap = this.settings.position === `${p.docked}-right` ? 72 : 16;
      pop.classList.remove('above');
      pop.classList.add('centered', 'docked');
      place(pop, Math.max(8, innerWidth - w - 16), p.docked === 'top' ? gap : Math.max(8, innerHeight - ht - gap));
      return;
    }
    pop.classList.remove('docked');
    let x = innerWidth / 2 - w / 2, y = innerHeight / 2 - ht / 2;
    let above = false;
    let detached = !r;
    // Keep clear of the toolbar's dock, at the top or bottom of the window.
    const dock = this.ui.dock.getBoundingClientRect();
    const dockAtTop = this.settings.position.startsWith('top');
    const floor = dockAtTop || !dock.height ? innerHeight - 8 : dock.top - 8;
    const ceiling = dockAtTop && dock.height ? dock.bottom + 8 : 8;
    if (r) {
      x = Math.min(Math.max(8, r.x), innerWidth - w - 8);
      // 12px clear of the element leaves room for the pointer.
      const below = r.y + r.height + 12;
      above = below + ht > floor && r.y - ht - 12 >= ceiling;
      y = above ? r.y - ht - 12 : Math.max(ceiling, Math.min(below, floor - ht));
      // Pushed over the element in a short window: the pointer would aim at nothing.
      detached = !above && y !== below;
      // The pointer aims near the start of the element, within the card's rounded corners.
      const tail = Math.min(Math.max(r.x + Math.min(r.width / 2, 28) - x, 18), w - 18);
      pop.style.setProperty('--tail-x', `${Math.round(tail)}px`);
    }
    pop.classList.toggle('above', above);
    pop.classList.toggle('centered', detached);
    place(pop, x, y);
  }

  // ---- Pins ----

  private anchorFor(a: Annotation): Element | null {
    // A note belongs to its page: on another page of the site, an element with the same selector isn't it.
    // (Teammates' notes are filtered to this page in teamHere, and may come from a linked site.)
    if (!this.belongsHere(a)) return null;
    const cached = this.anchors.get(a.id);
    if (cached?.isConnected) return cached;
    const info = primaryInfo(a.target);
    const el = info ? relocate(info) : null;
    this.anchors.set(a.id, el);
    return el;
  }

  /**
   * Whether an element's box is on screen, inside the viewport and every box that clips it
   * (an overflow: auto panel, a modal). Its clipping boxes are found once and kept.
   */
  private inView(el: Element, r: DOMRect | DOMRectReadOnly): boolean {
    if (r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth) return false;
    let clips = this.clippers.get(el);
    if (!clips) {
      clips = [];
      for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
        const cs = getComputedStyle(p);
        if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') clips.push(p);
        if (cs.position === 'fixed') break;
      }
      this.clippers.set(el, clips);
    }
    for (const c of clips) {
      const b = c.getBoundingClientRect();
      if (r.bottom <= b.top || r.top >= b.bottom || r.right <= b.left || r.left >= b.right) return false;
    }
    return true;
  }

  /** Whether one of the user's notes was made on this page, here or on a linked site. */
  private here(a: Annotation): boolean {
    return onThisPage(a, this.linked);
  }

  /** A note made on a linked site (staging's, shown on localhost). */
  private fromLinked(a: Annotation): boolean {
    const o = noteOrigin(a);
    return o !== location.origin && this.linked.has(o);
  }

  /** A teammate's note (already filtered to this page in teamHere), or one of the user's made on this page. */
  private belongsHere(a: Annotation): boolean {
    return this.team.some((t) => t.annotation.id === a.id) || this.here(a);
  }

  /** All the elements of a note on several elements; empty for any other note. */
  private elementsFor(a: Annotation): Element[] {
    const t = a.target;
    if (t.kind !== 'element' || t.elements.length < 2 || !this.belongsHere(a)) return [];
    const cached = this.targetEls.get(a.id);
    if (cached?.length && cached.every((el) => el.isConnected)) return cached;
    const els = t.elements.map((info) => relocate(info)).filter((el): el is Element => !!el);
    this.targetEls.set(a.id, els);
    return els;
  }

  /** The elements the open popover is about, when there are several. */
  private pendingElements(): Element[] {
    const p = this.pending;
    if (!p) return [];
    if (p.els) return p.els.length > 1 ? p.els : [];
    const a = p.team?.annotation ?? (p.editing ? this.store.get(p.editing) : undefined);
    return a ? this.elementsFor(a) : [];
  }

  /**
   * Places a pin per note. Runs often (scroll, page changes, every 500 ms), so pins are
   * updated in place, never recreated: a click needs the same element under the press
   * and the release, and :hover is lost when the element is replaced. The pin under the
   * cursor also holds still, so a page whose element changes size on hover can't make it
   * jump away (the pin covers the element, which loses :hover, shrinks, moves the pin…).
   */
  private renderPins(): void {
    const seen = new Set<string>();
    const hold = (id: string) => ({
      onpointerenter: () => { this.heldPin = id; this.focusPin = id; this.positionFocus(); },
      onpointerleave: () => {
        if (this.heldPin === id) this.heldPin = null;
        if (this.focusPin === id) { this.focusPin = null; this.positionFocus(); }
      },
    });
    // The user's notes, numbered; then teammates' notes, labelled by their issue number.
    const items = [
      ...this.store.all().map((a, i) => {
        const [link] = Object.values(filedLinks(a));
        return {
          // A flow's steps are numbered within the flow.
          id: a.id, a, who: undefined as string | undefined, text: String(a.flow ? a.flow.step : i + 1), label: a.flow ? `Step ${a.flow.step}: ${a.comment}` : `Note ${i + 1}: ${a.comment}`, title: this.fromLinked(a) ? `${a.comment}\nMade on ${new URL(a.page.url).host}` : a.comment, link,
          cls: `pin ${pinState(a)}${link ? ' filed' : ''}${a.flow ? ' step' : ''}${this.fromLinked(a) ? ' linked' : ''}${this.teamFor(a)?.stage === 'review' ? ` review${this.teamFor(a)!.yours?.reporter ? ' check' : ''}` : ''}`,
          open: () => { const note = this.store.get(a.id); if (note) this.openPopover({ target: note.target, anchor: this.anchorFor(note), editing: note.id }); },
        };
      }),
      ...this.teamHere().map((t) => {
        const state = teamState(t);
        const review = !t.done && t.stage === 'review';
        const who = review ? (t.yours?.reporter ? 'deployed, check it' : 'deployed, in review') : state === 'mine' ? 'picked by you' : state === 'taken' ? `picked by ${t.assignee!.name}` : state === 'free' ? 'free to pick' : '';
        return {
        // The assignee's initials sit in the pin, so who has it shows without opening it.
        id: `t:${t.annotation.id}`, a: t.annotation, who: state === 'taken' || state === 'mine' ? initials(t.assignee?.name ?? '') || undefined : undefined,
        text: t.key.split('-').pop() ?? t.key,
        label: `${t.key} (${t.status}${who ? `, ${who}` : ''}): ${t.annotation.comment}`,
        title: `${t.key} · ${t.status}${who ? ` · ${who}` : ''}\n${t.annotation.comment}`, link: undefined as string | undefined,
        cls: `pin team${state ? ` ${state}` : ''}${review ? ` review${t.yours?.reporter ? ' check' : ''}` : ''}`,
        open: () => this.openPopover({ target: t.annotation.target, anchor: this.anchorFor(t.annotation), team: t }),
        };
      }),
    ];
    const spots: Array<{ id: string; entry: PinEntry; x: number; y: number; asking: boolean }> = [];
    for (const item of items) {
      const { a } = item;
      const el = this.anchorFor(a);
      if (!el) continue;
      // A text note's pin sits at the start of its words, not the corner of a whole paragraph.
      const words = this.textRangeOf(item.id, a.target, el)?.getClientRects()[0];
      const r = words && words.width > 0 ? words : el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      seen.add(item.id);
      let entry = this.pinEls.get(item.id);
      if (!entry) {
        const pin = h('button', { 'data-id': item.id, ...hold(item.id) });
        entry = { pin, tag: null, x: NaN, y: NaN, open: item.open, a };
        pin.addEventListener('click', () => this.pinEls.get(item.id)?.open());
        this.pinEls.set(item.id, entry);
        this.ui.pins.append(pin);
      }
      entry.open = item.open;
      entry.a = a;
      const { pin } = entry;
      const link = item.link;
      setIfChanged(pin, 'className', item.cls);
      setIfChanged(pin, 'title', item.title);
      setIfChanged(pin, 'textContent', item.text);
      if (item.who) { if (pin.dataset.who !== item.who) pin.dataset.who = item.who; } else if (pin.dataset.who !== undefined) delete pin.dataset.who;
      if (pin.getAttribute('aria-label') !== item.label) pin.setAttribute('aria-label', item.label);
      if (link) {
        entry.tag ??= h('a', { class: 'pin-key', target: '_blank', rel: 'noopener noreferrer', ...hold(item.id) });
        if (!entry.tag.isConnected) this.ui.pins.append(entry.tag);
        setIfChanged(entry.tag, 'href', link);
        setIfChanged(entry.tag, 'textContent', linkLabel(link));
        setIfChanged(entry.tag, 'title', `Open ${linkLabel(link)}`);
      } else if (entry.tag) {
        entry.tag.remove();
        entry.tag = null;
      }
      // Out of view (scrolled away, or clipped by a scrolling box): no pin, rather than one stuck to the edge.
      if (!this.inView(el, r)) { pin.hidden = true; if (entry.tag) entry.tag.hidden = true; continue; }
      spots.push({ id: item.id, entry, x: Math.min(r.right - 12, innerWidth - 26), y: r.top - 12, asking: !!a.ask });
    }

    // Pins that would sit on top of each other (several notes on one element) become one circle with
    // their count; clicking it stacks them below it, each with its issue key.
    const groups: Array<typeof spots> = [];
    for (const s of spots) {
      const g = groups.find((x) => Math.abs(x[0]!.x - s.x) <= 14 && Math.abs(x[0]!.y - s.y) <= 14);
      if (g) g.push(s); else groups.push([s]);
    }
    const clusters = new Set<string>();
    for (const g of groups) {
      const { x, y } = g[0]!;
      const key = g[0]!.id;
      const expanded = g.length > 1 && !!this.openGroup && g.some((s) => s.id === this.openGroup);
      if (g.length > 1 && !expanded) {
        for (const s of g) { s.entry.pin.hidden = true; if (s.entry.tag) s.entry.tag.hidden = true; }
        clusters.add(key);
        let c = this.clusterEls.get(key);
        if (!c) {
          c = h('button', {
            'data-cluster': key,
            onpointerenter: () => { this.focusPin = key; this.positionFocus(); },
            onpointerleave: () => { if (this.focusPin === key) { this.focusPin = null; this.positionFocus(); } },
          });
          c.addEventListener('click', (e) => { e.stopPropagation(); this.openGroup = key; this.renderPins(); });
          this.clusterEls.set(key, c);
          this.ui.pins.append(c);
        }
        c.hidden = false;
        setIfChanged(c, 'className', `pin cluster${g.some((s) => s.asking) ? ' asking' : ''}`);
        setIfChanged(c, 'textContent', String(g.length));
        const label = `${g.length} notes on this element. Click to show them.`;
        setIfChanged(c, 'title', label);
        if (c.getAttribute('aria-label') !== label) c.setAttribute('aria-label', label);
        c.setAttribute('aria-expanded', 'false');
        place(c, x, y);
        continue;
      }
      // One pin, or an open group: each in its place, stacked down (up near the bottom of the window).
      const up = y + g.length * 28 > innerHeight - 8;
      g.forEach((s, i) => {
        const { entry } = s;
        entry.pin.hidden = false;
        if (entry.tag) entry.tag.hidden = false;
        entry.pin.classList.toggle('grouped', g.length > 1);
        if (this.heldPin === s.id) return;
        const px = x, py = g.length > 1 ? y + (up ? -i : i) * 28 : s.y;
        const sx = g.length > 1 ? px : s.x;
        if (sx !== entry.x || py !== entry.y || (entry.tag && !entry.tag.style.translate)) {
          entry.x = sx;
          entry.y = py;
          place(entry.pin, sx, py);
          if (entry.tag) place(entry.tag, Math.min(sx + 26, innerWidth - 90), py + 2);
        }
      });
    }
    for (const [key, c] of this.clusterEls) {
      if (clusters.has(key)) continue;
      c.remove();
      this.clusterEls.delete(key);
    }
    // The open group is gone (its notes deleted or moved apart): forget it.
    if (this.openGroup && !groups.some((g) => g.length > 1 && g.some((s) => s.id === this.openGroup))) this.openGroup = null;
    for (const [id, e] of this.pinEls) {
      if (seen.has(id)) continue;
      e.pin.remove();
      e.tag?.remove();
      this.pinEls.delete(id);
      if (this.focusPin === id) { this.focusPin = null; this.positionFocus(); }
      if (this.heldPin === id) this.heldPin = null;
    }
  }

  /** Outlines what the hovered pin is about: its words for a text note, else its element. */
  private positionFocus(): void {
    const box = this.ui.focus;
    const entry = this.focusPin ? this.pinEls.get(this.focusPin) : undefined;
    const el = entry ? this.anchorFor(entry.a) : null;
    const rects: DOMRect[] = [];
    if (entry && el) {
      const many = this.elementsFor(entry.a);
      if (many.length) rects.push(...many.map((e) => e.getBoundingClientRect()));
      else rects.push(this.textRangeOf(this.focusPin!, entry.a.target, el)?.getBoundingClientRect() ?? el.getBoundingClientRect());
    }
    const shown = rects.filter((r) => r.width > 0 || r.height > 0);
    box.hidden = shown.length === 0;
    // One outline per element; the boxes are reused, so the fade-in plays once.
    while (box.children.length > shown.length) box.lastElementChild!.remove();
    while (box.children.length < shown.length) box.append(h('div', { class: 'focus' }));
    shown.forEach((r, i) => place(box.children[i] as HTMLElement, r.x - 4, r.y - 4, r.width + 8, r.height + 8));
  }

  private renderSelection(): void {
    clear(this.ui.selected);
    // While the popover is open, the elements the note will be about stay marked.
    for (const el of this.selection.length ? this.selection : this.pendingElements()) {
      if (!el.isConnected) continue;
      const r = el.getBoundingClientRect();
      const box = h('div', { class: 'selected' });
      place(box, r.x, r.y, r.width, r.height);
      this.ui.selected.append(box);
    }
    const chip = this.ui.chip;
    clear(chip);
    chip.hidden = this.selection.length === 0 || !!this.pending;
    if (!chip.hidden) {
      chip.append(
        icon('layers', 15),
        h('span', {}, h('b', {}, `${this.selection.length} selected`), ' · Shift-click more or press Enter'),
        h('button', { class: 'btn sm primary', onclick: () => void this.annotateElements(this.selection, this.selection[this.selection.length - 1] ?? null).catch((err: unknown) => this.annotateFailed(err)) }, 'Comment'),
        h('button', { class: 'btn icon sm ghost', 'aria-label': 'Clear selection', onclick: () => { this.selection = []; this.render(); } }, icon('x', 14)),
      );
    }
  }

  /** Re-positions everything that follows page elements, at most once per frame. */
  private schedule(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.renderPins();
      this.renderMarks();
      this.renderSelection();
      this.positionHover();
      this.positionPopover();
      this.positionAsk();
      this.positionFocus();
      this.renderAskAlert();
    });
  }

  // ---- Handlers ----

  private enabledHandlers(): Handler[] {
    return this.handlers.filter((hd) => this.options.alwaysOn?.includes(hd.name) || !this.settings.disabledHandlers.includes(hd.name));
  }

  private connectHandlers(): void {
    for (const hd of this.handlers) {
      if (!hd.twoWay) continue;
      const off = hd.onUpdate?.((u) => this.applyUpdate(u));
      if (off) this.cleanups.push(off);
      const ids = this.store.all()
        .filter((a) => a.sentTo?.includes(hd.name) && (a.status === 'pending' || a.status === 'acknowledged'))
        .map((a) => a.id);
      if (ids.length > 0 && hd.sync) {
        hd.sync(ids).then((updates) => updates.forEach((u) => this.applyUpdate(u))).catch(() => {});
      }
    }
  }

  private applyUpdate(u: StatusUpdate): void {
    this.store.update(u.id, {
      status: u.status, ...(u.reply !== undefined ? { reply: u.reply } : {}), ...(u.ask !== undefined ? { ask: u.ask ?? undefined } : {}),
      ...(u.thread ? { thread: u.thread } : {}),
    });
  }

  private refreshAvailability(): void {
    for (const hd of this.handlers) {
      if (!hd.available) continue;
      hd.available().then((v) => v, () => false).then((v) => {
        if (this.available.get(hd.name) !== v) { this.available.set(hd.name, v); this.render(); }
      });
    }
  }

  private applyResult(hd: Handler, r: AnnotationResult): void {
    const current = this.store.get(r.id);
    if (!current || !r.ok) return;
    const next = applyResult(current, hd, r);
    if (next !== current) this.store.update(r.id, next);
  }

  /** Queues a send behind any send in progress through the same handler, so none is dropped. */
  private sendWith(hd: Handler, ids?: string[]): Promise<void> {
    const run = (this.sendQueue.get(hd.name) ?? Promise.resolve()).then(() => this.sendNow(hd, ids));
    this.sendQueue.set(hd.name, run);
    void run.finally(() => { if (this.sendQueue.get(hd.name) === run) this.sendQueue.delete(hd.name); });
    return run;
  }

  private async sendNow(hd: Handler, ids?: string[]): Promise<void> {
    // Picked when the turn comes, so notes a previous send filed are skipped.
    const drafts = this.store.all().filter((a) => isUnsent(a, hd) && (!ids || ids.includes(a.id)));
    if (drafts.length === 0) return;
    this.sending.add(hd.name);
    this.render();
    try {
      const res = await hd.send(drafts, { toMarkdown, onResult: (r) => this.applyResult(hd, r) });
      if (res.results) {
        for (const r of res.results) this.applyResult(hd, r);
        const failed = res.results.filter((r) => !r.ok).length;
        if (res.ok) this.toast(res.message ?? `Sent ${drafts.length} note${drafts.length === 1 ? '' : 's'} via ${hd.label}.`);
        else this.toast(res.message ?? `${failed} of ${drafts.length} note${drafts.length === 1 ? '' : 's'} failed. They stay as drafts.`, true);
      } else if (res.ok) {
        for (const a of drafts) this.applyResult(hd, { id: a.id, ok: true });
        this.toast(res.message ?? `Sent ${drafts.length} note${drafts.length === 1 ? '' : 's'} via ${hd.label}.`);
      } else {
        this.toast(res.message ?? `${hd.label} failed.`, true);
      }
    } catch (err) {
      this.toast(`${hd.label} failed: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      this.sending.delete(hd.name);
      this.render();
    }
  }

  private toast(message: string, error = false): void {
    const t = this.ui.toast;
    clear(t);
    t.append(icon(error ? 'alert' : 'check', 14), h('span', {}, message));
    t.className = error ? 'toast error' : 'toast';
    t.hidden = true;
    void t.offsetWidth; // restart the entrance animation for back-to-back toasts
    t.hidden = false;
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => { t.hidden = true; }, error ? 5000 : 3000);
  }

  // ---- Bar and panels ----

  private render(): void {
    this.root.dataset.theme = this.settings.theme;
    if (this.settings.color) this.root.style.setProperty('--mark', this.settings.color);
    else this.root.style.removeProperty('--mark');
    this.ui.dock.className = `dock ${this.settings.position}`;
    this.renderBar();
    this.renderPanel();
    this.renderPopover();
    this.renderPins();
    this.renderMarks();
    this.renderSelection();
    this.renderAskAlert();
  }

  /**
   * The agent's question or permission request shows on its note's pin, but the user may be on
   * another page, scrolled away, or looking at a state where the element is hidden. Then an alert
   * slides in at the right side, top or bottom (toward the pin when it's on this page), without taking the
   * keyboard or covering the page; it goes once the pin is in view, the note is opened, or it's dismissed.
   */
  private renderAskAlert(): void {
    if (document.visibilityState === 'hidden') return;
    const box = this.ui.alert;
    const waiting: Array<{ a: Annotation; where: 'above' | 'below' | 'away' }> = [];
    for (const a of this.store.all()) {
      if (!a.ask || this.shownAsks.has(a.ask.id)) continue;
      const where = this.pinPlace(a);
      if (this.pending?.editing === a.id || where === 'here') this.shownAsks.add(a.ask.id);
      else waiting.push({ a, where });
    }
    const first = waiting[0];
    // Redrawn only when it changes, so hover and focus on its buttons survive scrolling.
    const key = first ? [first.a.id, first.a.ask!.id, first.where, waiting.length, this.settings.position].join('|') : '';
    if (box.dataset.key === key) return;
    box.dataset.key = key;
    clear(box);
    box.hidden = !first;
    if (!first) return;
    const { a, where } = first;
    const ask = a.ask!;
    const who = agentWho(this.handlers, a);
    const permission = ask.kind === 'permission';
    const n = this.store.all().findIndex((x) => x.id === a.id) + 1;
    const side = where === 'below' ? 'bottom' : 'top';
    // On the right, at the top or bottom toward the pin; clear of the toolbar when it's in that corner.
    box.className = `edge-alert glass ${side}${this.settings.position === `${side}-right` ? ' near-dock' : ''}`;
    box.setAttribute('aria-label', permission ? `${who} needs your OK` : `${who} asks`);
    const place = where === 'above' ? `Note ${n}, above` : where === 'below' ? `Note ${n}, below` : `Note ${n}${this.notePath(a) ? ` on ${this.notePath(a)}` : ', not showing'}`;
    const open = h('button', { class: `btn sm${permission ? '' : ' primary'}`, 'data-action': 'show-ask', onclick: () => this.showAskNote(a, side) },
      permission ? 'Show' : 'Answer', where === 'away' ? null : h('span', { class: `ea-arrow ${side}` }, icon('chevron', 13)));
    box.append(
      h('div', { class: 'ea-icon' }, icon(permission ? 'alert' : 'sparkle', 14)),
      h('div', { class: 'ea-body' },
        h('div', { class: 'ea-title' }, permission ? `${who} needs your OK` : `${who} asks`, h('span', { class: 'ea-where' }, ` · ${place}`),
          waiting.length > 1 ? h('span', { class: 'ea-more' }, `+${waiting.length - 1} more`) : null),
        h('div', { class: 'ea-text', title: ask.text }, ask.text)),
      h('div', { class: 'ea-actions' },
        permission ? h('button', { class: 'btn sm', 'data-action': 'deny', onclick: () => void this.answerAsk(a, { askId: ask.id, behavior: 'deny' }) }, 'Deny') : null,
        permission ? h('button', { class: 'btn sm primary', 'data-action': 'allow', onclick: () => void this.answerAsk(a, { askId: ask.id, behavior: 'allow' }) }, 'Allow') : null,
        open,
        h('button', {
          class: 'btn icon sm', 'data-action': 'dismiss-ask', 'aria-label': 'Dismiss', 'data-tip': 'Dismiss',
          onclick: () => { this.shownAsks.add(ask.id); this.renderAskAlert(); },
        }, icon('x', 14))),
    );
  }

  /** Where the note's pin is from the user's view. */
  private pinPlace(a: Annotation): 'here' | 'above' | 'below' | 'away' {
    const el = this.anchorFor(a);
    if (!el) return 'away';
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return 'away';
    if (r.bottom <= 0) return 'above';
    if (r.top >= innerHeight) return 'below';
    return r.right <= 0 || r.left >= innerWidth ? 'away' : 'here';
  }

  /** The note's page path when it's another page of this site. */
  private notePath(a: Annotation): string | null {
    try {
      const u = new URL(a.page.url);
      const there = u.pathname + u.search;
      return u.origin === location.origin && there !== location.pathname + location.search ? there : null;
    } catch { return null; }
  }

  /** From the alert: opens the note in the alert's place at the right side, with the answer box ready, and scrolls its pin into view. */
  private showAskNote(a: Annotation, side: 'top' | 'bottom'): void {
    if (a.ask) this.shownAsks.add(a.ask.id);
    const el = this.anchorFor(a);
    el?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    this.openPopover({ target: a.target, anchor: el, editing: a.id, docked: side });
    this.ui.popover.querySelector<HTMLElement>('[data-field="ask-answer"], [data-action="allow"]')?.focus();
  }

  private renderBar(): void {
    const bar = this.ui.bar;
    clear(bar);
    const all = this.store.all();
    const drafts = all.filter((a) => isUnsent(a)).length;
    if (this.options.badge) bar.append(h('span', { class: `badge env-${this.options.badge}`, title: 'Environment' }, this.options.badge));
    const shortcut = formatShortcut(this.settings.shortcut);
    bar.append(
      h('button', {
        class: `btn annotate${this.mode ? ' on' : ''}`, 'aria-pressed': String(this.mode), 'data-action': 'annotate',
        'aria-label': this.mode ? 'Annotating' : 'Annotate', 'aria-keyshortcuts': shortcut,
        title: `Annotate (${shortcut}): click, Shift-click, drag, or Alt-drag text. Outside annotate mode, select text and click Comment.`, onclick: () => this.setAnnotating(!this.mode),
      }, icon('cursor', 15), h('span', { class: 'lbl' }, this.mode ? 'Annotating' : 'Annotate')),
    );
    if (this.options.flow && this.options.flow.record !== false) bar.append(...this.flowControls());
    bar.append(
      h('button', {
        class: `btn notes${this.panel === 'list' ? ' on' : ''}`, 'data-action': 'list', 'aria-expanded': String(this.panel === 'list'),
        'aria-label': `Notes (${all.length}${drafts > 0 ? `, ${drafts} not sent` : ''})`, title: 'Notes', onclick: () => this.notesClicked(),
      }, icon('notes', 15), h('span', { class: 'lbl' }, 'Notes'), h('span', { class: 'count' }, all.length)),
    );
    const enabled = this.enabledHandlers();
    if (enabled.length > 0) bar.append(h('span', { class: 'sep' }));
    for (const hd of enabled) {
      const unavailable = this.available.get(hd.name) === false;
      const sending = this.sending.has(hd.name);
      // Per destination: a note filed in one tracker can still go to another.
      const drafts = all.filter((a) => isUnsent(a, hd)).length;
      bar.append(h('button', {
        class: 'btn', 'data-handler': hd.name, 'aria-label': sending ? `${hd.label}: sending…` : hd.label,
        disabled: drafts === 0 || unavailable || sending,
        title: unavailable ? `${hd.label} is not available` : drafts === 0 ? 'No draft notes to send' : `Send ${drafts} draft note${drafts === 1 ? '' : 's'}`,
        onclick: () => void this.sendWith(hd),
      }, sending ? h('span', { class: 'spinner' }) : icon(handlerIcon(hd), 15), h('span', { class: 'lbl' }, sending ? 'Sending…' : hd.label)));
    }
    bar.append(
      h('span', { class: 'sep' }),
      h('button', {
        class: `btn icon${this.panel === 'settings' ? ' on' : ''}`, 'data-action': 'settings', 'aria-label': 'Settings',
        'aria-expanded': String(this.panel === 'settings'), 'data-tip': 'Settings', onclick: () => this.togglePanel('settings'),
      }, icon('sliders')),
    );
    const close = this.options.onClose;
    if (close) {
      bar.append(h('button', { class: 'btn icon', 'data-action': 'close', 'aria-label': 'Hide toolbar', 'data-tip': 'Hide toolbar', onclick: () => close() }, icon('x')));
    }
  }

  /** Flow: starts a recording; while recording, shows the time, stops it, and counts the page's problems. */
  private flowControls(): HTMLElement[] {
    const button = this.flowButton();
    if (!this.flowRun) {
      if (!this.options.flow?.replay || this.options.flow.replayOnly) return [button];
      const open = this.panel === 'flow-mode';
      const replay = this.replayWanted();
      return [button, h('button', {
        class: `btn icon flow-menu${open ? ' on' : ''}${replay ? ' replay' : ''}`, 'data-action': 'flow-mode', 'aria-haspopup': 'menu', 'aria-expanded': String(open),
        disabled: this.flowBusy || (!!this.flowForm && !this.flowForm.filed.some(Boolean)),
        'aria-label': `What Flow records: ${replay ? 'video and replay' : 'video'}`, 'data-tip': replay ? 'Recording: video + replay' : 'Recording: video',
        onclick: () => { this.panel = open ? 'none' : 'flow-mode'; this.render(); },
      }, icon('chevron', 12))];
    }
    const bumped = this.flowBumped;
    return [button, ...(['error', 'warning', 'network'] as const).map((k) => {
      const n = this.flowCounts[k];
      const label = `${n} ${n === 1 ? PROBLEM_LABEL[k].one : PROBLEM_LABEL[k].many}`;
      return h('button', {
        class: `btn problem k-${k}${n ? ' has' : ''}${bumped.has(k) ? ' bump' : ''}${this.panel === 'problems' && this.problems.kind === k ? ' on' : ''}`,
        'data-flow-count': k, 'aria-label': label, 'data-tip': label, onclick: () => this.openProblems(k),
      }, icon(PROBLEM_LABEL[k].icon, 14), h('span', { class: 'n' }, n));
    })];
  }

  private flowButton(): HTMLButtonElement {
    const recording = !!this.flowRun;
    this.flowClock = null;
    if (!recording) {
      const waiting = !!this.flowForm && !this.flowForm.filed.some(Boolean);
      return h('button', {
        class: 'btn flow', 'data-action': 'flow', disabled: this.flowBusy || waiting, 'aria-label': this.flowBusy ? 'Flow: starting…' : 'Record a flow',
        title: waiting ? 'Send or discard the recorded flow first.' : this.options.flow?.replayOnly
          ? 'Record a flow: a replay of this page while you click through it. Press again to stop.'
          : `Record a flow: a video of this tab${this.replayWanted() ? ' and a replay of the page' : ''} while you click through it. Press again to stop.`,
        onclick: () => void this.toggleFlow(),
      }, this.flowBusy ? h('span', { class: 'spinner' }) : icon('record', 15), h('span', { class: 'lbl' }, 'Flow'));
    }
    const clock = h('span', { class: 'clock' }, formatClock(Date.now() - this.flowRun!.startedAt));
    this.flowClock = clock;
    return h('button', {
      class: 'btn flow rec', 'data-action': 'flow', 'aria-pressed': 'true', disabled: this.flowBusy,
      'aria-label': this.flowBusy ? 'Flow: stopping…' : 'Stop recording', title: this.options.flow?.replayOnly ? 'Recording a replay of this page. Press to stop.' : this.flowRun!.replay ? 'Recording this tab, with a replay. Press to stop.' : 'Recording this tab. Press to stop.', onclick: () => void this.toggleFlow(),
    }, this.flowBusy ? h('span', { class: 'spinner' }) : h('span', { class: 'rec-dot', 'aria-hidden': 'true' }), clock, icon('stop', 13));
  }

  /** The Notes button: the host's own view of the notes when it has one, else the toolbar's list. */
  private notesClicked(): void {
    const open = this.options.openNotes;
    // Closing an open list never goes elsewhere.
    if (!open || this.panel === 'list') { this.togglePanel('list'); return; }
    void Promise.resolve().then(open).catch(() => false).then((shown) => { if (!shown) this.togglePanel('list'); });
  }

  private togglePanel(p: 'list' | 'settings'): void {
    this.panel = this.panel === p ? 'none' : p;
    this.recordingShortcut = false;
    if (this.panel !== 'none') this.refreshAvailability();
    this.render();
  }

  private renderPanel(): void {
    const panel = this.ui.panel;
    // Typing in the flow form survives redraws: keep the focused field and caret.
    const active = this.shadow.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
    const field = active?.dataset?.field;
    const caret = field ? [active!.selectionStart, active!.selectionEnd] as const : null;
    clear(panel);
    panel.classList.remove('flow-form');
    const flow = this.panel === 'none' && !!this.flowForm && !!this.options.flow;
    panel.hidden = this.panel === 'none' && !flow;
    if (this.panel === 'list') this.renderList(panel);
    if (this.panel === 'settings') this.renderSettings(panel);
    if (this.panel === 'problems') this.renderProblems(panel);
    if (this.panel === 'flow-mode') this.renderFlowMode(panel);
    if (flow) this.renderFlowForm(panel);
    if (field) {
      const el = panel.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-field="${field}"]`);
      if (el && !el.disabled) { el.focus(); if (caret) el.setSelectionRange(caret[0], caret[1]); }
    }
  }

  private panelHead(title: string, extra?: Node): HTMLElement {
    return h('div', { class: 'panel-head' },
      h('h2', {}, title, extra),
      h('button', { class: 'btn icon sm ghost', 'aria-label': 'Close panel', onclick: () => { this.panel = 'none'; this.render(); } }, icon('x', 14)),
    );
  }

  private renderList(panel: HTMLElement): void {
    const all = this.store.all();
    panel.append(this.panelHead('Notes', all.length > 0 ? h('span', { class: 'count' }, all.length) : undefined));
    if (all.length === 0) {
      panel.append(h('div', { class: 'empty' },
        h('span', { class: 'glyph' }, icon('notes', 20)),
        h('strong', {}, 'No notes yet'),
        h('span', {}, `Press ${formatShortcut(this.settings.shortcut)} and click any element to leave a note.`),
      ));
      return;
    }
    const row = (a: Annotation, i: number, el: Element | null) =>
      h('div', { class: `row${el || !this.here(a) ? '' : ' detached'}`, 'data-id': a.id },
        h('span', { class: `num s-${a.status}` }, i + 1),
        h('button', {
          class: 'body',
          onclick: () => {
            if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
            this.openPopover({ target: a.target, anchor: el, editing: a.id });
          },
        },
          h('div', { class: 'comment' }, a.comment),
          h('div', { class: 'meta' },
            h('i', { class: `dot s-${a.status}` }),
            h('span', {}, `${a.status === 'acknowledged' ? workingLabel(agentWho(this.handlers, a)) : STATUS_LABEL[a.status]} · ${describeTarget(a.target).title}`),
            el ? null : this.here(a) ? h('span', { class: 'warn' }, '· detached') : h('span', {}, `· ${pagePath(a)}`),
          ),
        ),
        h('button', { class: 'btn icon sm del', 'aria-label': `Delete note ${i + 1}`, onclick: () => this.deleteNote(a, el) }, icon('trash', 14)),
      );
    const attached: HTMLElement[] = [];
    const detached: HTMLElement[] = [];
    const elsewhere: HTMLElement[] = [];
    all.forEach((a, i) => {
      const el = this.anchorFor(a);
      (!this.here(a) ? elsewhere : el || !primaryInfo(a.target) ? attached : detached).push(row(a, i, el));
    });
    if (attached.length > 0) panel.append(h('div', { class: 'list' }, ...attached));
    if (elsewhere.length > 0) {
      panel.append(
        h('h3', {}, 'On other pages'),
        h('div', { class: 'list' }, ...elsewhere),
      );
    }
    if (detached.length > 0) {
      panel.append(
        h('h3', {}, 'Detached'),
        h('div', { class: 'note' }, "These elements weren't found after the page changed."),
        h('div', { class: 'list' }, ...detached),
      );
    }
    const done = all.filter((a) => a.status === 'resolved' || a.status === 'dismissed');
    const drafts = all.filter((a) => isUnsent(a)).length;
    panel.append(h('div', { class: 'panel-foot' },
      h('span', {}, drafts > 0 ? `${drafts} draft${drafts === 1 ? '' : 's'} ready to send` : 'All notes sent'),
      h('button', { class: 'btn sm ghost', disabled: done.length === 0, onclick: () => this.store.remove(done.map((a) => a.id)) }, `Clear done (${done.length})`),
    ));
  }

  private renderSettings(panel: HTMLElement): void {
    const update = (patch: Partial<Settings>) => {
      this.settings = { ...this.settings, ...patch };
      saveSettings(this.settingsKey, this.settings, this.storage);
      this.render();
    };
    const position = h('select', {
      'aria-label': 'Toolbar position',
      onchange: () => update({ position: position.value as ToolbarPosition }),
    }, ...POSITIONS.map(([v, label]) => h('option', { value: v, selected: v === this.settings.position }, label)));
    const theme = h('select', {
      'aria-label': 'Toolbar theme',
      onchange: () => update({ theme: theme.value as ToolbarTheme }),
    }, ...THEMES.map(([v, label]) => h('option', { value: v, selected: v === this.settings.theme }, label)));
    panel.append(
      this.panelHead('Settings'),
      h('h3', {}, 'General'),
      h('div', { class: 'field' }, h('span', {}, 'Shortcut'),
        h('button', {
          class: `keycap${this.recordingShortcut ? ' recording' : ''}`, 'data-action': 'record-shortcut',
          onclick: () => { this.recordingShortcut = !this.recordingShortcut; this.render(); },
        }, this.recordingShortcut ? 'Press keys…' : formatShortcut(this.settings.shortcut))),
      h('div', { class: 'field' }, h('span', {}, 'Theme'), h('span', { class: 'select' }, theme, icon('chevron', 14))),
      h('div', { class: 'field colors' }, h('span', { id: 'aui-color-label' }, 'Annotation color'),
        h('div', { class: 'swatches', role: 'radiogroup', 'aria-labelledby': 'aui-color-label' },
          ...ANNOTATION_COLORS.map((c) => {
            const on = this.settings.color === c.value;
            const sw = h('button', {
              type: 'button', class: 'swatch', role: 'radio', 'aria-checked': String(on), 'aria-label': c.name, title: c.name,
              'data-color': c.value || 'default', tabindex: on ? '0' : '-1',
              onclick: () => update({ color: c.value }),
            });
            sw.style.setProperty('--c', c.value || 'var(--accent)');
            return sw;
          }))),
      h('div', { class: 'field' }, h('span', {}, 'Position'), h('span', { class: 'select' }, position, icon('chevron', 14))),
    );
    const switchable = this.handlers.filter((hd) => !this.options.alwaysOn?.includes(hd.name));
    if (switchable.length > 0) {
      panel.append(h('h3', {}, 'Send to'));
      for (const hd of switchable) {
        const box = h('input', {
          type: 'checkbox', class: 'switch', checked: !this.settings.disabledHandlers.includes(hd.name), 'data-handler-toggle': hd.name,
          onchange: () => update({
            disabledHandlers: box.checked
              ? this.settings.disabledHandlers.filter((n) => n !== hd.name)
              : [...this.settings.disabledHandlers, hd.name],
          }),
        });
        const state = this.available.get(hd.name);
        const sub = !hd.available
          ? h('span', { class: 'sub' }, hd.twoWay ? 'Two-way' : 'One-way')
          : state === undefined
            ? h('span', { class: 'sub' }, h('i', { class: 'dot' }), 'Checking…')
            : state
              ? h('span', { class: 'sub' }, h('i', { class: 'dot ok' }), 'Connected')
              : h('span', { class: 'sub' }, h('i', { class: 'dot off' }), 'Not running');
        panel.append(h('div', { class: 'field' }, h('label', {}, h('span', {}, h('span', {}, hd.label), sub), box)));
      }
    }
    panel.append(h('h3', {}, 'More'));
    panel.append(h('button', { class: 'btn sm ghost wide', 'data-action': 'take-tour', onclick: () => { this.panel = 'none'; this.render(); this.startTour('toolbar'); } }, 'Take the tour'));
    for (const l of this.options.links ?? []) panel.append(h('button', { class: 'btn sm ghost wide', onclick: () => l.onClick() }, l.label));
    panel.append(h('div', { class: 'panel-foot' }, h('span', {}, this.options.storage ? 'Saved by the extension.' : 'Saved in this browser for this project.')));
  }
}

/** 83000 → "1:23". */
export function formatClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** 3_400_000 → "3.2 MB". */
export function formatBytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

const PROBLEM_LABEL: Record<FlowEventKind, { title: string; one: string; many: string; icon: IconName }> = {
  error: { title: 'Errors', one: 'error', many: 'errors', icon: 'alert' },
  warning: { title: 'Warnings', one: 'warning', many: 'warnings', icon: 'warning' },
  network: { title: 'Network', one: 'failed request', many: 'failed requests', icon: 'network' },
};
