import { Toolbar, type InitOptions, type ToolbarController } from './toolbar.js';

export type { InitOptions, ToolbarController, EnrichContext, FlowHost, FlowSend, FlowSent, FlowRecording, FlowRun, NoteField, NoteFieldValues, ImproveHost, ImproveSettings, TourHost, TourId } from './toolbar.js';
export { startTour, placeCard, TOUR_CSS, type Tour, type TourOptions, type TourStep } from './tour.js';
export { MARKER_ATTRIBUTE, MARKER_VERSION, agentWho, formatBytes, formatClock, linkLabel, unfileWords, type UnfilePart } from './toolbar.js';
export type { Settings, ToolbarPosition, ToolbarStorage } from './store.js';
export { ANNOTATION_COLORS, DEFAULT_ANNOTATION_COLOR, localStorageBackend } from './store.js';
export { DEFAULT_SHORTCUT, formatShortcut } from './shortcut.js';

const INSTANCE = '__agenticUIToolbar';

/**
 * Mounts the toolbar. Calling it again (for example when hot reload re-runs
 * the dev-only import) replaces the previous instance instead of adding a second.
 */
export function init(options: InitOptions = {}): ToolbarController {
  const g = globalThis as Record<string, unknown>;
  (g[INSTANCE] as ToolbarController | undefined)?.destroy();
  if (typeof document === 'undefined') {
    return { annotations: [], isAnnotating: () => false, setAnnotating: () => {}, notify: () => {}, send: async () => {}, setTeamNotes: () => {}, openTeamNote: () => {}, openNote: () => {}, setFlow: () => {}, setFlowCounts: () => {}, flowStopped: () => {}, startTour: () => {}, destroy: () => {} };
  }
  const toolbar = new Toolbar(options);
  g[INSTANCE] = toolbar;
  return toolbar;
}
