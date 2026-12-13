import type { DaemonClient } from '../client.js';
import type { BridgeSession } from '../session.js';

/**
 * Connects one kind of coding agent to the bridge, the way adapters plug frameworks into
 * capture and handlers plug destinations into sending. The daemon is the same for every
 * agent; a driver turns its notes, questions and messages into whatever the agent speaks
 * (MCP tools, pushed events, a CLI's own protocol) and reports back through the session.
 */
export interface AgentDriver {
  /** Picked on the command line: `agentic-ui-bridge mcp --agent <name>`. */
  name: string;
  /** Shown in the side panel next to the session, e.g. "Claude Code". */
  label: string;
  capabilities: DriverCapabilities;
  /** Connects the agent to the bridge. Resolves once it's connected; the run's `closed` settles when the agent goes away. */
  start(ctx: DriverContext): Promise<DriverRun>;
}

/** What the agent can take part in beyond calling tools, so callers know what the developer will get. */
export interface DriverCapabilities {
  /** New notes, messages and answers reach the agent as they arrive. Without it, the agent finds them with `watch` or `list_pending`. */
  push: boolean;
  /** The agent's tool approval prompts appear in the browser, where the developer can allow or deny them. */
  permissions: boolean;
}

export interface DriverContext {
  /** The project root. */
  root: string;
  client: DaemonClient;
  /** This agent's session on the bridge; it was created for this run. */
  session: BridgeSession;
}

export interface DriverRun {
  /** Settles when the agent disconnects. The runner then calls `stop` and closes the session. */
  closed: Promise<void>;
  /** Stops anything the driver left running, such as an event loop. */
  stop(): void;
}
