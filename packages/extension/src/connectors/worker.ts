// The service worker parts of the connectors (see types.ts). Imported only by the
// service worker and the settings page, never by pages: this is where the sending
// code of every connector ends up.

import { azureDevOpsWorker } from './azure-devops.worker.js';
import { githubWorker } from './github.worker.js';
import { gitlabWorker } from './gitlab.worker.js';
import { jiraWorker } from './jira.worker.js';
import { linearWorker } from './linear.worker.js';
import { clickupWorker } from './clickup.worker.js';
import { mcpWorker } from './mcp.worker.js';
import { slackWorker } from './slack.worker.js';
import type { ConnectorWorker } from './types.js';

export const WORKERS: ConnectorWorker[] = [mcpWorker, jiraWorker, azureDevOpsWorker, linearWorker, githubWorker, gitlabWorker, clickupWorker, slackWorker];

export function worker(name: string): ConnectorWorker | undefined {
  return WORKERS.find((w) => w.name === name);
}
