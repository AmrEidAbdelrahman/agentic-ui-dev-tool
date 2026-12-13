import { clipboard } from '@agentic-ui/handler-clipboard';
import type { Connector } from './types.js';

/** Copies notes as agent-ready markdown. Runs in the page: copying needs the DOM. */
export const clipboardConnector: Connector = {
  name: 'clipboard',
  label: 'Copy',
  title: 'Clipboard',
  twoWay: false,
  runs: 'page',
  kind: 'copy',
  create: () => clipboard(),
};
