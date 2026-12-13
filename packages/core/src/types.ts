// Annotation schema v1. This file is the source of truth: the JSON Schema in
// @agentic-ui/schema is generated from it.

export interface Annotation {
  schemaVersion: 1;
  id: string;                  // uuid
  createdAt: string;           // ISO 8601
  comment: string;             // the user's feedback, as typed
  status: AnnotationStatus;
  sentTo?: string[];           // names of handlers the annotation was sent through
  reply?: string;              // latest reply from a two-way handler
  ask?: PendingAsk;            // the agent is waiting for the user's answer (two-way handlers)
  thread?: ThreadMessage[];    // follow-ups after sending, and the agent's replies, oldest first (two-way handlers)
  page: PageInfo;
  target: Target;
  build?: BuildInfo;           // Phase 3 fills commit on staging builds
  screenshot?: { dataUrl: string; rect: Rect };
  /** Screenshots taken after the first (the note menu's New screenshot), oldest first: 5 in all at most. */
  moreScreenshots?: Array<{ dataUrl: string; rect: Rect }>;
  details?: NoteDetails;       // extra context the user chose to include (extension settings)
  flow?: FlowStep;             // a numbered step of a recorded flow, filed with the flow
  report?: NoteReport;         // the ticket's structured fields: typed by the tester or drafted by a model and confirmed
  extensions?: Record<string, unknown>; // namespaced plugin data, e.g. { react: {...} }
}

/**
 * A note's ticket fields. The tester's own words stay in `comment`; this holds what the
 * tester filled in or confirmed from a model's draft (Improve). Every field is optional.
 */
export interface NoteReport {
  /** The ticket's title, already in the team's title format. */
  title?: string;
  /** One sentence for the top of the ticket, in the ticket language. Absent when the comment says it. */
  summary?: string;
  expected?: string;
  actual?: string;
  /** Steps to reproduce, in order, without numbers. */
  steps?: string[];
  /** One of the team's severities, e.g. "Minor". */
  severity?: string;
  /** Why the model chose that severity, shown on hover. */
  severityReason?: string;
  /** e.g. Visual, Functional, Content, Accessibility, Performance. */
  type?: string;
  /** The language the fields are written in, when the team set one, e.g. "English". */
  language?: string;
  /** What drafted it: "form" when typed by the tester, else the model, e.g. "Anthropic claude-opus-5-5". */
  by?: string;
  /** The clarifying question the tester answered before the draft. */
  clarified?: { question: string; answer: string };
  /** The severity in each tracker's terms, from the team's rules, e.g. { jira: 'Highest', 'azure-devops': '1 - Critical' }. */
  trackers?: Record<string, string>;
}

/** A note added while a flow was being recorded: its place in the flow. */
export interface FlowStep {
  /** The recording's ID. */
  id: string;
  /** 1, 2, 3… in the order the notes were added. */
  step: number;
  /** Milliseconds from the start of the recording to when the element was picked. */
  t: number;
}

/** Something that went wrong on the page while a flow was being recorded. */
export interface FlowEvent {
  /** Milliseconds from the start of the recording. */
  t: number;
  kind: FlowEventKind;
  message: string;
  /** File and line, e.g. `cart.js:42`. */
  source?: string;
  /** The same problem again right after, counted instead of listed. */
  count: number;
  /** For network problems. The address has no query string; status null when the request never got an answer. */
  request?: { method: string; url: string; status: number | null };
  /** The page's path when it happened. */
  page?: string;
}

export type FlowEventKind = 'error' | 'warning' | 'network';

export type FlowCounts = Record<FlowEventKind, number>;

export type AnnotationStatus =
  | 'draft'                    // saved in the browser, not sent yet
  | 'pending'                  // sent to a two-way handler, not seen yet
  | 'acknowledged'
  | 'resolved'
  | 'dismissed';

export interface PageInfo {
  url: string;                 // origin + path; query and hash are dropped
  route?: string;              // route pattern if an adapter knows it, e.g. /orders/:id
  hashRoute?: string;          // the route in the hash for apps that route there, e.g. #/orders/12 (its own query dropped)
  title: string;
  viewport: { width: number; height: number; dpr: number };
  colorScheme: 'light' | 'dark';
}

export type Target =
  | { kind: 'element'; elements: ElementInfo[] }
  | { kind: 'text'; text: string; element: ElementInfo }
  | { kind: 'area'; rect: Rect; elements: ElementInfo[]; omitted?: number };

export interface ElementInfo {
  selector: string;            // stable selector, prefers data-testid, id, aria
  tag: string;
  rect: Rect;
  anchors: GrepAnchors;        // always filled, works with no source info
  styles?: Record<string, string>;
  component?: ComponentInfo;
  shadowHost?: string;         // selector of the host when inside an open shadow root
}

export interface GrepAnchors {
  text?: string;
  testId?: string;
  ariaLabel?: string;
  role?: string;
  classNames?: string[];
  attributes?: Record<string, string>;
}

export interface ComponentInfo {
  framework: string;
  name: string;
  hierarchy: string[];         // outermost to innermost
  source?: SourceLocation;     // where the component is defined
  callSite?: SourceLocation;   // where it is rendered from
  environment?: 'client' | 'server'; // 'server' when the nearest component is a React Server Component
}

/**
 * Context about the tester's setup, problems on the page, and the element, captured
 * when the note is saved. Each part is optional: users choose what to include.
 */
export interface NoteDetails {
  browser?: { name: string; version: string; os: string };
  display?: { zoom?: number; screen: Size; window: Size; dpr: number; touch: boolean; orientation: 'portrait' | 'landscape' };
  locale?: { language: string; timeZone: string; utcOffset: string };
  preferences?: { reducedMotion: boolean; highContrast: boolean; forcedColors: boolean; darkMode: boolean };
  network?: { online: boolean; type?: string; downlinkMbps?: number; rttMs?: number; saveData?: boolean };
  scroll?: { y: number; height: number; percent: number };
  /** Requests that failed (HTTP 400 and up), most recent last. Addresses without query strings. */
  requests?: Array<{ url: string; status: number; kind: string; secondsAgo: number }>;
  /** Errors on the page since the toolbar opened, most recent last. */
  errors?: Array<{ message: string; source?: string; count: number; secondsAgo: number }>;
  /** Milliseconds, except CLS. */
  performance?: { loadMs?: number; lcpMs?: number; cls?: number; inpMs?: number };
  /** Paths of the pages visited before this one on the site, oldest first. */
  journey?: string[];
  element?: ElementDetails;
  /** URL parameters the site keeps, e.g. `{ tab: 'billing' }`. */
  query?: Record<string, string>;
  /** Values read from the page as the site's settings name them, e.g. `{ Role: 'admin' }`. */
  pageValues?: Record<string, string>;
}

export interface ElementDetails {
  /** Sections the element is in, outermost first, and the heading above it. */
  context?: { sections: string[]; heading?: string };
  /** e.g. "disabled", "expanded", "text cut off". */
  state?: string[];
  accessibility?: { name?: string; role?: string; contrast?: number; contrastNeeded?: number };
  image?: { src?: string; natural: Size; shown: Size };
  link?: string;
  html?: string;
  font?: { family: string; status: 'loaded' | 'failed' | 'system' };
}

export interface Size { width: number; height: number }

/**
 * A note filed by someone on the team, read back from where it went (a Jira issue),
 * so everyone visiting the same site sees it on the page. Read-only.
 */
export interface TeamNote {
  /** Where and what: the original note, without its screenshot. */
  annotation: Annotation;
  /** e.g. SHOP-142. */
  key: string;
  url: string;
  /** The tracker's own status name, e.g. "In Progress". */
  status: string;
  done: boolean;
  /** Short facts for the card, e.g. "Assignee: Ada Lovelace". */
  lines: string[];
  /** The handler (and extension connector) it came from, e.g. "jira": where Pick and Release go. */
  source?: string;
  /** Who works on it; null when nobody has picked it yet. Absent when the tracker didn't say. */
  assignee?: TeamPerson | null;
  /** Who filed it. */
  reporter?: TeamPerson;
  /** The user is its assignee or its reporter. */
  yours?: { assignee: boolean; reporter: boolean };
  /**
   * Where it is in the tester/developer flow: to do, being fixed, deployed and waiting for the
   * reporter to check it (review), or done. Absent when the tracker can't tell.
   */
  stage?: TeamStage;
  /** The site it was filed on (an origin), when that's another site than the page showing it, e.g. staging on localhost. */
  from?: string;
}

export interface TeamPerson { id: string; name: string }

export type TeamStage = 'todo' | 'progress' | 'review' | 'done';

/**
 * What can be done to a teammate's note. The developer picks or releases it, starts it (sent to a
 * coding agent) and marks it deployed (review); the reporter resolves it, or sends it back as not
 * fixed (reopen) with a reason.
 */
export type TeamAction = 'pick' | 'release' | 'start' | 'review' | 'resolve' | 'reopen';

/** The answer to picking or releasing a teammate's note. */
export interface TeamActionResult {
  ok: boolean;
  message: string;
}

/** A status a ticket can move to from where it is now (a Jira transition, an Azure DevOps state). */
export interface TeamStatusOption {
  /** What to send back to move it: a Jira transition ID, an Azure DevOps state name. */
  id: string;
  /** The status it ends up in, e.g. "In Review". */
  name: string;
  stage?: TeamStage;
}

/** The statuses a ticket can move to, for the note menu's Change status. */
export type TeamStatusList =
  | { ok: true; current: string; options: TeamStatusOption[] }
  | { ok: false; message: string };

export interface BuildInfo { commit?: string; branch?: string; env?: 'dev' | 'staging' | 'prod' }
export interface SourceLocation { file: string; line?: number; column?: number }
export interface Rect { x: number; y: number; width: number; height: number }

// ---- Plugin interfaces ----

/** What an adapter returns. Partial, because core merges results from several adapters. */
export type AdapterResult = Partial<ComponentInfo>;

export interface Adapter {
  name: string;
  detect(): boolean;
  resolve(el: Element): AdapterResult | null | Promise<AdapterResult | null>;
  route?(): string | undefined;
  /** Called when annotate mode turns on, to warm caches before the first capture. */
  prepare?(): void | Promise<void>;
}

export interface Handler {
  name: string;
  label: string;
  schemaVersions: number[];
  twoWay: boolean;
  /**
   * Files each note once at the destination (an issue, a message), so a note sent here
   * can still go to other destinations, and is never sent here twice. Leave unset for
   * handlers that leave no record, like the clipboard.
   */
  files?: boolean;
  /** The handler's settings. Hosts build a settings form from it and validate with `validateConfig`. */
  configSchema?: ConfigSchema;
  /** Choices for a field marked `x-options`, loaded with the settings entered so far (e.g. Jira projects). */
  configOptions?(field: string, config: Record<string, unknown>): Promise<ConfigOption[]>;
  /**
   * Checks the settings against the destination (e.g. signs in), for a "Connect" button.
   * May return values it looked up, such as an ID, for the form to fill in.
   */
  checkConfig?(config: Record<string, unknown>): Promise<ConfigCheck>;
  available?(): Promise<boolean>;
  send(batch: Annotation[], ctx: HandlerContext): Promise<HandlerResult>;
  onUpdate?(cb: (u: StatusUpdate) => void): () => void;
  sync?(ids: string[]): Promise<StatusUpdate[]>;
  /** Answers the agent's question or permission request on a note (see `PendingAsk`). */
  answer?(id: string, answer: AskAnswer): Promise<void>;
  /** Adds a follow-up comment to a sent note; the agent takes the note up again. Returns the note's new state. */
  followUp?(id: string, text: string): Promise<StatusUpdate>;
  /**
   * Deletes what this handler filed for these notes (e.g. their Jira issues), when the user
   * deletes the notes and agrees to. A note's result is ok when its record is gone, or was
   * already; a failed note should be kept so nothing is lost.
   */
  unfile?(batch: Annotation[], ctx: HandlerContext): Promise<HandlerResult>;
  /** `unfile` closes the record instead of deleting it (GitHub issues can't be deleted through the API). */
  unfileCloses?: boolean;
  /**
   * Rewrites what these notes were filed as from the notes as they are now: the title,
   * description and severity (Improve on a sent note). `was` is each note's ticket fields
   * before, by note id, so a severity label can be swapped. Screenshots already on the
   * record stay; nothing is filed again.
   */
  refile?(batch: Annotation[], ctx: HandlerContext, was?: Record<string, NoteReport | undefined>): Promise<HandlerResult>;
  /**
   * Swaps the screenshot on what the note was filed as for the note's current one: the old
   * screenshot is removed and the new one attached. A note without a screenshot just has
   * the old one removed.
   */
  reshoot?(a: Annotation, ctx: HandlerContext): Promise<HandlerResult>;
}

export interface HandlerContext {
  toMarkdown(batch: Annotation[]): string;
  /** The validated settings for this handler, when the host manages them (the extension does). */
  config?: Record<string, unknown>;
  /**
   * Called as soon as one annotation is done, before the rest of the batch.
   * The host saves it right away, so an interrupted batch never repeats finished work.
   */
  onResult?(result: AnnotationResult): void | Promise<void>;
}

export interface HandlerResult {
  ok: boolean;                 // true only if every annotation succeeded
  message?: string;
  links?: string[];
  /** One entry per annotation. Without it, `ok` applies to the whole batch, as in Phase 1. */
  results?: AnnotationResult[];
  /** The user must change the handler's settings to fix this (e.g. an expired token); hosts can open them. */
  fix?: 'settings';
  /** Settings fields the error is about, so a form can point at them. */
  fields?: string[];
}

export interface AnnotationResult {
  id: string;
  ok: boolean;
  /** Where the annotation was filed, e.g. a Jira issue. A linked annotation is no longer a draft to send. */
  link?: string;
  message?: string;
  /**
   * Filed with nothing to link to (a Slack webhook post): no longer a draft, like a linked note.
   * Ignored when `link` is set.
   */
  filed?: boolean;
  /** Merged into the annotation's `extensions`, e.g. { jira: { key, url } }. */
  extensions?: Record<string, unknown>;
}

/**
 * A two-way handler's agent is waiting on the user: a question about the note, or
 * approval to use a tool while working on it. Live only; the host drops it when answered.
 */
export interface PendingAsk {
  id: string;
  kind: 'question' | 'permission';
  /** The question, or what the agent wants to do. */
  text: string;
  /** For permissions, the tool's input (a command, a file path). */
  detail?: string;
  /** For questions, choices the user can pick from; they can also type their own answer. */
  options?: string[];
}

/** The user's answer to a PendingAsk: `text` for a question, `behavior` for a permission. */
export interface AskAnswer { askId: string; text?: string; behavior?: 'allow' | 'deny' }

/** One message in a note's conversation after it was sent. */
export interface ThreadMessage { id: string; from: 'developer' | 'agent'; text: string; at: string }

/**
 * `ask: null` clears a question that was answered or withdrawn; leaving it out keeps the current one.
 * `thread`, when present, is the note's whole conversation.
 */
export interface StatusUpdate { id: string; status: AnnotationStatus; reply?: string; ask?: PendingAsk | null; thread?: ThreadMessage[] }

// ---- Handler settings (a small JSON Schema subset) ----

export interface ConfigSchema {
  type: 'object';
  properties: Record<string, ConfigField>;
  required?: string[];
}

export interface ConfigField {
  type: 'string' | 'boolean' | 'number';
  title: string;
  description?: string;
  default?: string | boolean | number;
  enum?: Array<string | number>;
  format?: 'uri' | 'email';
  /** Secret: kept in local storage only, masked in forms, never exported or synced. */
  writeOnly?: boolean;
  /** Choices come from `Handler.configOptions(field, config)`. */
  'x-options'?: boolean;
  /**
   * Fields that must be filled before this field's options can load. The settings form
   * reloads this field when an options field listed here changes, and treats a plain
   * field listed here as connection details (changing it asks to connect again).
   */
  'x-depends'?: string[];
  /**
   * A map of named values (stored as a JSON object string). Its keys come from
   * `configOptions(field)`, and the form shows one input per key: e.g. the
   * required Jira fields that have no default.
   */
  'x-map'?: boolean;
  /** Show the field only when another field has this value, e.g. the cloud ID for scoped tokens. */
  'x-show-if'?: { field: string; equals: string | number | boolean };
  /** Label for the empty choice of an options field, e.g. "Unassigned". Default "Choose…". */
  'x-empty'?: string;
}

export interface ConfigOption { value: string; label: string }

export interface ConfigCheck { ok: boolean; message: string; config?: Record<string, unknown> }

// ---- Agent sessions (the bridge's session feed) ----

/** A coding agent's session on the bridge, connected through one of its agent drivers. */
export interface SessionInfo {
  id: string;
  /** e.g. "claude-code 2.1.4", from the MCP handshake. */
  client?: string;
  /** The driver's label, e.g. "Claude Code". Bridges before API level 5 leave it out. */
  agent?: string;
  startedAt: string;
  lastSeen: string;
  connected: boolean;
}

/**
 * One thing that happened between the developer and Claude Code, as the bridge saw it.
 * Questions and permission prompts are sent again with the same id when answered.
 */
export type SessionFeedEntry = { id: string; at: string; session?: string } & (
  | { kind: 'session'; state: 'connected' | 'disconnected'; client?: string }
  | { kind: 'notes'; notes: Array<{ id: string; comment: string }> }
  | { kind: 'status'; note: string; comment: string; status: AnnotationStatus; reply?: string }
  | { kind: 'question'; askId: string; note: string; comment: string; text: string; options?: string[]; open: boolean; answer?: string }
  | { kind: 'permission'; requestId: string; note?: string; tool: string; text: string; detail?: string; open: boolean; outcome?: 'allow' | 'deny' | 'elsewhere' }
  | {
    kind: 'message'; from: 'developer' | 'claude'; text: string;
    /** Developer messages: whether a session has collected it yet. */ delivered?: boolean;
    /** A follow-up on a note, rather than a message to the session. */ note?: string; comment?: string;
  }
);

/** GET /feed on the bridge. */
export interface SessionFeed { project: string; sessions: SessionInfo[]; entries: SessionFeedEntry[] }

/** The bridge's `feed` server-sent event: a new or changed entry, and/or the sessions list. */
export interface SessionFeedEvent { entry?: SessionFeedEntry; sessions?: SessionInfo[] }
