import { claudeCode } from './claude-code.js';
import { anyMcp, codex, copilot, cursor, gemini, grok } from './pull.js';
import type { AgentDriver } from './types.js';

export type { AgentDriver, DriverCapabilities, DriverContext, DriverRun } from './types.js';

/** Every agent the bridge can drive. Add a driver here to make it available on the command line. */
export const DRIVERS: readonly AgentDriver[] = [claudeCode, cursor, codex, grok, gemini, copilot, anyMcp];

/** What `agentic-ui-bridge mcp` drives without --agent, so existing .mcp.json files and the plugin keep working. */
export const DEFAULT_DRIVER = claudeCode;

export function findDriver(name: string): AgentDriver | undefined {
  return DRIVERS.find((d) => d.name === name);
}
