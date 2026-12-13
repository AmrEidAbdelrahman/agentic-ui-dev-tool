import { DaemonClient } from './client.js';
import { ensureConfig } from './config.js';
import { DEFAULT_DRIVER } from './drivers/index.js';
import type { AgentDriver } from './drivers/types.js';
import { BridgeSession } from './session.js';

/** Runs one agent session on this project's bridge with a driver, until the agent goes away. */
export async function runAgent(root: string, driver: AgentDriver = DEFAULT_DRIVER): Promise<void> {
  const config = await ensureConfig(root);
  const client = new DaemonClient(root, config);
  // Start the daemon now so the toolbar can send right away; calls retry if this fails.
  await client.ensureRunning().catch((err: unknown) => console.error(`[agentic-ui] ${String(err)}`));
  const session = new BridgeSession(client, undefined, driver.label);
  const run = await driver.start({ root, client, session });
  await run.closed;
  run.stop();
  await session.close();
}

/** Entry point for `agentic-ui-bridge mcp`: the Claude Code session. */
export const runMcp = (root: string): Promise<void> => runAgent(root);
