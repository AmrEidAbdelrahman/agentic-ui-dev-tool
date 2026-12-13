// The connectors the extension ships (their page parts; worker.ts has the rest).
// Manifest V3 can't load remote code, so every connector is bundled; adding one
// means adding it to this list.
//
// A site has Copy, its coding agent when switched on, and one destination (a tracker or
// Slack). The user connects as many destinations as they like under Settings, and each
// site picks the one its notes go to.

import { validateConfig } from '@agentic-ui/core';
import type { Connector, ConnectorInfo } from './types.js';
import { clipboardConnector } from './clipboard.js';
import { azureDevOpsConnector } from './azure-devops.js';
import { githubConnector } from './github.js';
import { gitlabConnector } from './gitlab.js';
import { jiraConnector } from './jira.js';
import { linearConnector } from './linear.js';
import { clickupConnector } from './clickup.js';
import { mcpConnector } from './mcp.js';
import { slackConnector } from './slack.js';
import { handlerConfig, isLocal, type SiteSettings } from '../shared.js';

export type { Connector, ConnectorInfo, ConnectorWorker, ActionContext, PageContext, NoteDescription } from './types.js';

/** In button order. */
export const CONNECTORS: Connector[] = [clipboardConnector, mcpConnector, jiraConnector, azureDevOpsConnector, linearConnector, githubConnector, gitlabConnector, clickupConnector, slackConnector];

/** The trackers (and Slack) a site can send to, in the order a site picks from them. */
export const DESTINATIONS: Connector[] = CONNECTORS.filter((c) => c.kind === 'destination');

export function connector(name: string): Connector | undefined {
  return CONNECTORS.find((c) => c.name === name);
}

/**
 * Destinations whose saved settings are complete, by name, leaving out what a site can set
 * itself (a Jira project per site). A site with no pick uses the only one, if there's one.
 */
export async function connectedDestinations(): Promise<string[]> {
  const ok = await Promise.all(DESTINATIONS.map(async (c) => {
    if (!c.settings) return true;
    const perSite = Object.keys(c.siteSchema?.properties ?? {});
    const schema = { ...c.settings.schema, required: (c.settings.schema.required ?? []).filter((k) => !perSite.includes(k)) };
    return validateConfig(schema, await handlerConfig(c.name)).ok;
  }));
  return DESTINATIONS.filter((_, i) => ok[i]).map((c) => c.name);
}

/**
 * The site's destination: its pick (null: none), else the only connected one. A pick of a
 * connector since removed counts as none.
 */
export function siteDestination(s: SiteSettings | undefined, connected: readonly string[]): Connector | null {
  const name = s?.destination !== undefined ? s.destination : connected.length === 1 ? connected[0]! : null;
  return DESTINATIONS.find((c) => c.name === name) ?? null;
}

/** Whether the site's coding agent button is on. Default: on for localhost. */
export const siteAgent = (origin: string, s: SiteSettings | undefined) => s?.agent ?? isLocal(origin);

/** The connectors on a site, in button order: Copy, the agent when on, the destination. */
export function siteConnectors(origin: string, s: SiteSettings | undefined, connected: readonly string[]): Connector[] {
  const dest = siteDestination(s, connected);
  return CONNECTORS.filter((c) => c.kind === 'copy' || (c.kind === 'agent' && siteAgent(origin, s)) || c === dest);
}

/**
 * Connectors that list the team's notes on a site: the site's destination, and each linked
 * site's (a developer's localhost needs no destination to see staging's tickets).
 */
export function teamConnectors(origin: string, s: SiteSettings, others: readonly string[], linked: (origin: string) => SiteSettings | undefined, connected: readonly string[]): Connector[] {
  const names = new Set([origin, ...others].map((o) => siteDestination(o === origin ? s : linked(o), connected)?.name));
  return CONNECTORS.filter((c) => c.teamNotes && c.team && names.has(c.name));
}

export const info = (c: Connector): ConnectorInfo => ({ name: c.name, label: c.label, twoWay: c.twoWay });
