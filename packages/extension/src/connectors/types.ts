// The contract every destination implements to plug into the extension. A connector
// wraps a core Handler (which knows how to send) with what the extension needs around
// it: settings, site defaults, host access, page controls and side panel details.
//
// Each connector has two parts, so pages stay small however many connectors there are:
//   <name>.ts         Connector: labels, settings schema, page controls. Loaded by every
//                     page, so it must not import the handler's sending code.
//   <name>.worker.ts  ConnectorWorker: the handler and actions. Loaded only by the
//                     service worker and the settings page.
// To add one: write the handler package, add both files, and list them in index.ts
// and worker.ts. (Page connectors, like the clipboard, need no worker part.)

import type { Annotation, ConfigSchema, Handler, TeamNote } from '@agentic-ui/core';
import type { NoteField } from '@agentic-ui/toolbar';

/** Runs in the service worker for one site. */
export interface ActionContext {
  origin: string;
  /** This connector's settings for the site: saved settings, secrets, then the site's overrides. */
  config(): Promise<Record<string, unknown>>;
  /** The connector's handler for the site. */
  handler(): Promise<Handler>;
  /** One of the site's stored notes. */
  note(id: string): Promise<Annotation | undefined>;
  /** Changes one of the site's stored notes and returns the new note. */
  updateNote(id: string, fn: (a: Annotation) => Annotation): Promise<Annotation | undefined>;
}

/** Runs in the page (content script) for one site. */
export interface PageContext {
  origin: string;
  /** Runs one of the connector's `actions` in the service worker. */
  call<T>(action: string, args?: Record<string, unknown>): Promise<T>;
  /** Whether the connector is set up for this site. Cached briefly, so fields can share one check. */
  available(): Promise<boolean>;
}

/** What the side panel shows under a note. Each action is called with `{ id, ...args }` and returns `{ ok, message? }`. */
export interface NoteDescription {
  info?: string[];
  actions?: Array<{ label: string; action: string; args?: Record<string, unknown> }>;
  /** A text box and button; the action is called with `{ id, text }`. */
  input?: { label: string; action: string; button: string; placeholder?: string };
}

export interface Connector {
  /** Matches the handler's name; used in storage keys and messages. */
  name: string;
  /** The send button, e.g. "Send to Jira". */
  label: string;
  /** The destination, for headings and messages, e.g. "Jira". */
  title: string;
  twoWay: boolean;
  /** Files each note once (see `Handler.files`). */
  files?: boolean;
  /**
   * Where sending runs: 'page' in the page or side panel, for handlers that need the
   * DOM (the clipboard); 'worker' in the service worker, which holds tokens and can
   * reach hosts the user allowed.
   */
  runs: 'page' | 'worker';
  /**
   * Its place on a site: 'copy' is on every site; 'agent' is the site's coding agent switch
   * (default on for localhost); 'destination' is a tracker, and a site uses one of them.
   */
  kind: 'copy' | 'agent' | 'destination';
  /** Page connectors only: the handler, built in the page or side panel. */
  create?(origin: string): Handler;
  /** Settings with a form under Settings, built from the schema. */
  settings?: {
    schema: ConfigSchema;
    /** Hosts the handler calls with these settings; Chrome is asked for access to them. */
    hosts(config: Record<string, unknown>): string[];
  };
  /** Settings a site can override, e.g. its own Jira project. Shown in the site's form. */
  siteSchema?: ConfigSchema;
  /** Adds page-side behavior to the relayed handler, e.g. a live status stream. */
  page?(h: Handler, ctx: PageContext): Handler;
  /**
   * Notes the team filed through this connector from the site (e.g. open Jira issues),
   * shown to everyone as read-only pins. Called when the toolbar opens and now and then after.
   */
  teamNotes?(ctx: PageContext): Promise<TeamNote[]>;
  /**
   * Picking and releasing teammates' notes: worker actions called with `{ key }` (the TeamNote's
   * key) that return a TeamActionResult. Pick checks the tracker first, so only one person gets it.
   * Trackers with the tester/developer flow also move it on: start (sent to a coding agent), review
   * (deployed), resolve and reopen (the reporter; reopen also takes `{ reason }`).
   */
  team?: { pick: string; release: string } & Partial<Record<'start' | 'review' | 'resolve' | 'reopen' | 'statuses' | 'status', string>>;
  /** Extra controls in the note popover, shown while the connector is on for the site. */
  noteFields?(ctx: PageContext): NoteField[];
  /**
   * Deleting a note can delete what it was filed as, after asking: the worker action
   * (called with `{ ids }`, returns a HandlerResult) and what to call one, e.g. "issue".
   * `closes`: the action closes the record instead (GitHub issues), and the prompt says so.
   */
  unfile?: { action: string; noun: string; closes?: boolean };
  /**
   * Improve on a sent note: the worker action (called with `{ notes, was }`, returns a
   * HandlerResult) that rewrites the record a note was filed as, from the note as it is now.
   */
  refile?: { action: string };
  /**
   * The note menu's Update / Remove screenshot on a sent note: the worker action (called with
   * `{ note }`, returns a HandlerResult) that swaps the screenshot on the note's record.
   */
  reshoot?: { action: string };
  /**
   * Files recorded flows: the worker action, called with `{ id, title, description, steps }`
   * and returning a `FlowFileReply`. A site's first connector with it gets the flow form's button.
   */
  flow?: { action: string };
  /** Offer "Send to <title> now" on new notes. */
  sendNow?: boolean;
  /** Details and buttons for a note in the side panel. */
  describe?(a: Annotation): NoteDescription;
  /** An extra block in a site's form and on the connector's page, e.g. pairing with the bridge. Null to show nothing. */
  siteBlock?(origin: string): Promise<HTMLElement | null>;
  /**
   * How to set the destination up, at the top of its settings page. A connector with a
   * guide or a siteBlock gets a settings page even without a settings schema; the page
   * lists every site whose siteBlock isn't null.
   */
  guide?(): HTMLElement;
  /** A word on the site's state, next to the connector in the Sites list, e.g. "not paired". */
  siteStatus?: {
    get(origin: string): Promise<{ text: string; ok: boolean } | null>;
    /** Whether a change to this storage key can change a status, so the list redraws. */
    changesWith(key: string): boolean;
  };
  /** On that page, when no site can use the destination, e.g. "pairs with sites on localhost". */
  noSites?: string;
}

/** The service worker part of a 'worker' connector. */
export interface ConnectorWorker {
  name: string;
  /** The handler that sends for `origin`. The settings page calls it without an origin. */
  create(origin?: string): Handler | Promise<Handler>;
  /** Whether sending can work on this site. Default: the settings are complete. */
  available?(ctx: ActionContext): Promise<boolean>;
  /** Calls for the connector's page parts (`PageContext.call`). Arguments and results must be JSON. */
  actions?: Record<string, (ctx: ActionContext, args: Record<string, unknown>) => Promise<unknown>>;
}

/** What the content script needs to know about a site's connectors (sent in the hello reply). */
export interface ConnectorInfo { name: string; label: string; twoWay: boolean }
